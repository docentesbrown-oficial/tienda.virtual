'use strict';
// APP es la única fuente de opciones de venta y precios. Las fotos de tapas conservan el Web App original.
const CATALOG_SHEET_URL = 'https://docs.google.com/spreadsheets/d/1X9T964wGiCFp5RvQxzWNBUjNi0WtFjf_/edit?gid=885679872#gid=885679872';
const CSV_URL = 'https://docs.google.com/spreadsheets/d/e/2PACX-1vTXegIgxvYuUiHgQBgJIvIexndD6QYUi-UKz0lGem04RYDLkOo3OmdXNME1e63A3g/pub?gid=885679872&single=true&output=csv';
const CSV_FALLBACK_URL = 'https://docs.google.com/spreadsheets/d/1X9T964wGiCFp5RvQxzWNBUjNi0WtFjf_/export?format=csv&gid=885679872';
const WA_NUMBER = '5491135585647';
const COVERS_API_URL = 'https://script.google.com/macros/s/AKfycbzjZS1BWh0XBanQGWgGD4EJGbI4MqQwBbeUV60F68p7-2VNd2558gzCec-Vxgwd5saq/exec';
const PEDIDOS_API_URL = COVERS_API_URL;
const $ = id => document.getElementById(id);
const money = value => '$' + Number(value).toLocaleString('es-AR');
const norm = value => String(value ?? '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const emptyDiscount = () => ({code:'',percent:0,isTwoPayments:false});
let CATALOG = null, covers = [], coverState = 'loading', cart = [], selectedSize = '', selectedCover = '', appliedDiscount = emptyDiscount();
let currentCheckoutOrderId = '', orderSubmissionLocked = false, loading = false;

// CSV compatible con comillas, saltos de línea y comas escapadas de Google Sheets.
function csvRows(csv) {
    const rows = []; let row = [], field = '', quoted = false;
    for (let i=0;i<csv.length;i++) {
        const c=csv[i];
        if(c==='"') { if(quoted && csv[i+1]==='"'){field+='"';i++;} else quoted=!quoted; }
        else if(!quoted && c===','){row.push(field);field='';}
        else if(!quoted && (c==='\n'||c==='\r')){if(c==='\r'&&csv[i+1]==='\n')i++;row.push(field);rows.push(row);row=[];field='';}
        else field+=c;
    }
    if(quoted) throw Error('CSV incompleto.');
    if(field.length||row.length){row.push(field);rows.push(row);}
    return rows;
}
function parseNumber(raw) {
    let s=String(raw??'').trim().replace(/[$\s\u00a0]/g,'');
    if(!s) return NaN;
    // 13.040,00 / 13,040.00 / 13040 / 0,25
    if(s.includes(',')&&s.includes('.')) s=s.lastIndexOf(',')>s.lastIndexOf('.')?s.replace(/\./g,'').replace(',','.'):s.replace(/,/g,'');
    else if(/^\d{1,3}(\.\d{3})+$/.test(s)) s=s.replace(/\./g,'');
    else if(/^\d{1,3}(,\d{3})+$/.test(s)) s=s.replace(/,/g,'');
    else s=s.replace(',','.');
    return /^\d+(\.\d+)?$/.test(s)?Number(s):NaN;
}
function parsePercent(raw){ const s=String(raw??'').trim(), n=parseNumber(s.replace('%','')); return s.includes('%')?n:(n>0&&n<=1?n*100:n); }
function parseData(csv) {
    const rows=csvRows(csv), headers=(rows.shift()||[]).map(norm);
    const expected=['cursos a4','precio a4','tematicas','precio tematicas','adicionales a4','precio a4','codigo','descuento','cursos a5','precio a5','adicionales a5','precio','interior a5','precio interior a5'];
    if(!expected.every((h,i)=>headers[i]===h)) throw Error('APP no tiene las 14 columnas esperadas (A:N).');
    const cat={A4:{courses:[],addons:[]},A5:{courses:[],addons:[]},themes:[],interiors:[],coupons:[]};
    const read=(row,col,target,isCoupon=false)=>{
        const name=String(row[col]??'').trim(); if(!name)return;
        const value=isCoupon?parsePercent(row[col+1]):parseNumber(row[col+1]);
        if(!Number.isFinite(value)||value<0||(isCoupon&&value>100))throw Error('Valor inválido en APP: '+name);
        if(isCoupon){const code=name.toUpperCase();if(target.some(x=>x.code===code))throw Error('Código duplicado: '+code);target.push({code,discount:value});}
        else{if(target.some(x=>norm(x.name)===norm(name)))throw Error('Opción duplicada: '+name);target.push({name,price:value});}
    };
    for(const row of rows){read(row,0,cat.A4.courses);read(row,2,cat.themes);read(row,4,cat.A4.addons);read(row,6,cat.coupons,true);read(row,8,cat.A5.courses);read(row,10,cat.A5.addons);read(row,12,cat.interiors);}
    if(!cat.A4.courses.length||!cat.A5.courses.length||!cat.themes.length||!cat.interiors.length) throw Error('Faltan datos de cursos, temáticas o interiores en APP.');
    if([...cat.A4.courses,...cat.A5.courses].some(x=>x.price<=0))throw Error('Hay cursos sin precio positivo en APP.');
    return cat;
}
async function fetchWithTimeout(url, options={}, timeoutMs=10000){
    const controller=new AbortController(), timeout=setTimeout(()=>controller.abort(),timeoutMs);
    try{return await fetch(url,{...options,signal:controller.signal});}finally{clearTimeout(timeout);}
}
async function loadSpreadsheetCatalog(){
    let lastError;
    for(const url of [CSV_URL,CSV_FALLBACK_URL]){
        try{const res=await fetchWithTimeout(url,{cache:'no-store'});if(!res.ok)throw Error('HTTP '+res.status);return parseData(await res.text());}catch(e){lastError=e;}
    }
    throw lastError;
}
async function loadCoverCatalog(){
    coverState='loading';
    try{const res=await fetchWithTimeout(COVERS_API_URL,{cache:'no-store'});if(!res.ok)throw Error('HTTP '+res.status);const data=await res.json();if(data.ok===false||!Array.isArray(data.items))throw Error('Respuesta inválida');covers=data.items.filter(x=>x&&x.name&&/^https:\/\//i.test(x.image||x.thumbnail||'')).map(x=>({name:String(x.name),id:String(x.id||x.name),image:String(x.image||x.thumbnail)}));coverState='ready';}
    catch(e){console.warn('No se cargaron las fotos de tapa',e);covers=[];coverState='error';}
    if($('input-tema')?.value)renderCoverGallery();
}
async function startPage(){
    if(loading)return;loading=true;
    $('retry-catalog').hidden=true;$('catalog-status').textContent='Cargando catálogo actualizado…';
    for(const s of ['A4','A5']){$('size-'+s).disabled=true;$('price-'+s).textContent='Cargando…';}
    $('loading-screen').style.opacity='0';setTimeout(()=>$('loading-screen').style.display='none',400);
    loadCoverCatalog();
    try{CATALOG=await loadSpreadsheetCatalog();for(const s of ['A4','A5']){$('size-'+s).disabled=false;$('price-'+s).textContent='Desde '+money(Math.min(...CATALOG[s].courses.map(x=>x.price)));}$('catalog-status').textContent='';}
    catch(e){console.error(e);CATALOG=null;$('catalog-status').textContent='No pudimos cargar el catálogo actualizado. Intentá nuevamente en unos segundos.';$('retry-catalog').hidden=false;for(const s of ['A4','A5'])$('price-'+s).textContent='No disponible';}
    finally{loading=false;}
}
// Nombre comercial en APP -> nombres históricos de la carpeta de Google Drive.
const themeAliases={'ed fisica':['educacion fisica','ed fisica'],'literatura':['lengua y literatura','literatura'],'madres de la plaza':['madres','madres de la plaza'],'paisajes':['paisajes argentinos','paisajes']};
function themeCovers(name){const key=norm(name), aliases=themeAliases[key]||[key];return covers.filter(c=>{const n=norm(c.name).replace(/\s+\d+$/,'');return aliases.includes(n);});}
function renderCoverGallery(){
    const gallery=$('cover-gallery'), status=$('cover-gallery-status');if(!gallery||!status)return;
    const theme=$('input-tema').value, matches=themeCovers(theme);
    if(!theme){gallery.innerHTML='';status.textContent='';return;}
    if(coverState==='loading'){status.textContent='Cargando imágenes de tapas…';gallery.innerHTML='';return;}
    if(!matches.length){status.textContent=coverState==='error'?'No se pudieron cargar las imágenes. Podés continuar con la temática elegida; el modelo de tapa se coordinará por WhatsApp.':'Esta temática todavía no tiene imágenes asociadas. Podés continuar y coordinar la tapa por WhatsApp.';gallery.innerHTML='';selectedCover='';updateTotal();return;}
    status.textContent='Elegí el modelo de tapa.';
    gallery.innerHTML=matches.map((cover,i)=>`<button type="button" class="cover-option${selectedCover===cover.name?' selected':''}" aria-pressed="${selectedCover===cover.name}" data-index="${i}" onclick="selectCover(this)"><div class="cover-image-wrap"><img class="cover-image" loading="lazy" src="${esc(cover.image)}" alt="${esc(cover.name)}" onerror="this.style.visibility='hidden'"></div><span class="cover-label">${esc(cover.name)}</span><span class="cover-check">✓</span></button>`).join('');
    if(matches.length===1&&!selectedCover)selectCover(gallery.querySelector('button'));
    updateTotal();
}
function selectCover(button){const match=themeCovers($('input-tema').value)[Number(button.dataset.index)];if(!match)return;selectedCover=match.name;document.querySelectorAll('.cover-option').forEach(b=>{const on=b===button;b.classList.toggle('selected',on);b.setAttribute('aria-pressed',String(on));});updateTotal();}
function selectOptions(items,placeholder){
    return `<option value="" disabled selected>${esc(placeholder)}</option>`+items.map(x=>`<option value="${esc(x.name)}">${esc(x.name)}${x.price>0?' · '+money(x.price):''}</option>`).join('');
}
function createSelect(label,id,items,placeholder,onChange='updateTotal()'){
    return `<div class="form-group"><label class="section-title" style="display:block" for="input-${id}">${label} <span style="color:var(--danger-red)">*</span></label><div class="select-wrapper"><select id="input-${id}" onchange="${onChange}">${selectOptions(items,placeholder)}</select></div></div>`;
}
// Ambos nombres comerciales utilizados en la pestaña APP corresponden al mismo adicional.
const WEEK_CALENDAR_NAMES = new Set(['semana abierta con calendario','semana a la vista con calendario']);
const WEEK_COURSE_LIMIT = 10;
function isWeekWithCalendar(name){return WEEK_CALENDAR_NAMES.has(norm(name));}
function courseCount(name){
    const match=norm(name).match(/^(\d+)(?: cursos?)?$/);
    return match?Number(match[1]):NaN;
}
function weekCourseAllowed(name){const count=courseCount(name);return Number.isSafeInteger(count)&&count>0&&count<=WEEK_COURSE_LIMIT;}
function selectedWeekCalendar(){
    if(selectedSize!=='A5'||!CATALOG?.A5)return null;
    for(const box of document.querySelectorAll('#group-agenda input[type="checkbox"]:checked')){
        const addon=CATALOG.A5.addons[Number(box.dataset.index)];
        if(isWeekWithCalendar(addon?.name))return addon;
    }
    return null;
}
function syncCourseLimit(){
    const select=$('input-base'), note=$('course-limit-note');
    if(!select||!CATALOG?.[selectedSize])return;
    const week=selectedWeekCalendar(), limited=Boolean(week);
    const oldValue=select.value;
    const courses=CATALOG[selectedSize].courses.filter(c=>!limited||weekCourseAllowed(c.name));
    const flag=limited?'yes':'no';
    const invalid=Boolean(oldValue&&!courses.some(c=>c.name===oldValue));
    // Reconstruir la lista: los cursos incompatibles desaparecen, no quedan solo deshabilitados.
    if(select.dataset.weekLimit!==flag){
        select.innerHTML=selectOptions(courses,'Seleccioná la cantidad de cursos…');
        select.dataset.weekLimit=flag;
        select.value=invalid?'':oldValue;
    } else if(invalid) select.value='';
    if(note){
        note.hidden=!limited;
        if(limited)note.textContent=invalid?`${week.name}: máximo 10 cursos. Volvé a elegir la cantidad.`:`${week.name}: máximo 10 cursos.`;
        else note.textContent='';
    }
}
function renderConfigForm(size){
    const cat=CATALOG[size], fields=$('dynamic-fields');
    $('modal-title').textContent='Calificador '+size;
    fields.innerHTML=createSelect('Cantidad de cursos','base',cat.courses,'Seleccioná la cantidad de cursos…')
      +(size==='A5'?'<p id="course-limit-note" class="section-helper" role="status" hidden></p>':'')
      +createSelect('Temática','tema',CATALOG.themes,'Seleccioná una temática…','handleThemeSelection()')
      +`<div id="cover-gallery-status" class="cover-gallery-status" role="status"></div><div id="cover-gallery" class="cover-grid"></div>`
      +(size==='A5'?createSelect('Diseño interior','interior',CATALOG.interiors,'Seleccioná el interior…'):'')
      +`<div class="form-group"><div class="section-title">Adicionales</div><p class="section-helper">Seleccioná los adicionales que quieras sumar. Si no necesitás ninguno, dejalos sin marcar.</p><div class="checkbox-list" id="group-agenda">${cat.addons.map((a,i)=>{const isSheets=norm(a.name)==='hojas en blanco';return `<div class="checkbox-item-wrapper"><label class="checkbox-item" for="addon-${i}"><input id="addon-${i}" type="checkbox" data-index="${i}" onchange="toggleAddon(this)"><span>${esc(a.name)}${size==='A5'&&isWeekWithCalendar(a.name)?'<small style="display:block;color:var(--text-secondary);font-size:.8rem;margin-top:3px">Hasta 10 cursos</small>':''}</span><span class="checkbox-price">${money(a.price)}${isSheets?' / hoja':''}</span></label>${isSheets?`<div class="qty-input-wrapper" id="qty-wrap-${i}"><label for="qty-${i}">Cantidad de hojas</label><input id="qty-${i}" class="qty-input" type="number" min="1" step="1" value="10" inputmode="numeric" oninput="updateTotal()"></div>`:''}</div>`;}).join('')||'<p class="empty-options-note">No hay adicionales disponibles.</p>'}</div></div>`;
    selectedCover=''; updateTotal();
}
function handleThemeSelection(){selectedCover='';renderCoverGallery();updateTotal();}
function toggleAddon(box){const wrap=$('qty-wrap-'+box.dataset.index);if(wrap)wrap.classList.toggle('show',box.checked);updateTotal();}
function openConfigModal(size){if(!CATALOG||!CATALOG[size])return;selectedSize=size;renderConfigForm(size);$('config-modal').classList.add('active');document.body.style.overflow='hidden';$('config-form').scrollTop=0;}
function closeConfigModal(){$('config-modal').classList.remove('active');document.body.style.overflow='';}
function openCartModal(){renderCartItems();$('cart-modal-view').classList.add('active');document.body.style.overflow='hidden';}
function closeCartModal(){$('cart-modal-view').classList.remove('active');document.body.style.overflow='';}
function selection(){
    if(!CATALOG||!selectedSize)return {error:'Elegí un tamaño',total:0};
    const cat=CATALOG[selectedSize];
    const course=cat.courses.find(x=>x.name===$('input-base')?.value), theme=CATALOG.themes.find(x=>x.name===$('input-tema')?.value), interior=selectedSize==='A5'?CATALOG.interiors.find(x=>x.name===$('input-interior')?.value):null;
    const addons=[];let error='';
    if(!course)error='Elegí la cantidad de cursos';else if(!theme)error='Elegí una temática';else if(coverState==='loading')error='Esperá a que carguen las imágenes';else if(themeCovers(theme.name).length&&!selectedCover)error='Elegí un modelo de tapa';else if(selectedSize==='A5'&&!interior)error='Elegí el diseño interior';
    for(const box of document.querySelectorAll('#group-agenda input[type="checkbox"]:checked')){
        const i=Number(box.dataset.index), item=cat.addons[i]; if(!item)continue;
        const qInput=$('qty-'+i), quantity=qInput?Number(qInput.value):1;
        if(!Number.isSafeInteger(quantity)||quantity<1||!Number.isSafeInteger(Math.round(item.price*quantity))){error=error||'Ingresá una cantidad válida de hojas';continue;}
        addons.push({name:item.name,quantity,unitPrice:item.price,subtotal:item.price*quantity});
    }
    const week=selectedWeekCalendar();
    if(week&&(!course||!weekCourseAllowed(course.name)))error=`Elegí hasta 10 cursos para ${week.name}.`;
    // Si en APP se asigna un precio a la temática o al interior, se registra asimismo como adicional para conservar las cuentas históricas.
    const charges=[...addons];
    if(theme?.price>0)charges.push({name:'Temática: '+theme.name,quantity:1,unitPrice:theme.price,subtotal:theme.price});
    if(interior?.price>0)charges.push({name:'Interior: '+interior.name,quantity:1,unitPrice:interior.price,subtotal:interior.price});
    const total=(course?.price||0)+charges.reduce((sum,a)=>sum+a.subtotal,0);
    return {course,theme,interior,addons,charges,total,error};
}
function updateTotal(){syncCourseLimit();const s=selection();$('modal-price').textContent=money(s.total);$('btn-add-cart').disabled=Boolean(s.error);$('btn-add-cart').textContent=s.error?'Completá las opciones…':'Agregar al Pedido';$('validation-msg').textContent=s.error||'';}
function addToCart(){
    const s=selection();if(s.error){updateTotal();return;}
    const size=selectedSize,details=[`Tamaño: ${size}`,`${s.course.name} (${money(s.course.price)})`,`Temática: ${s.theme.name}${s.theme.price?' ('+money(s.theme.price)+')':''}`];
    if(selectedCover)details.push('Tapa: '+selectedCover);else details.push('Tapa: modelo a coordinar');
    if(s.interior)details.push('Interior: '+s.interior.name+(s.interior.price?' ('+money(s.interior.price)+')':''));
    for(const a of s.addons)details.push(`${a.name}${a.quantity!==1?' (x'+a.quantity+')':''} (${money(a.subtotal)})`);
    if(!s.addons.length)details.push('Adicionales: ninguno');
    cart.push({title:`Calificador Impreso para Profesores ${size}`,size,theme:s.theme.name,interior:s.interior?.name||'',coverModel:selectedCover,details,total:s.total,courseOption:s.course.name,coursePrice:s.course.price,coverName:s.theme.name,addons:s.charges,discountableTotal:s.total,nonDiscountableTotal:0});
    invalidateCheckoutOrder();closeConfigModal();revalidateCoupon();updateCartBar();
}
function invalidateCheckoutOrder(){currentCheckoutOrderId='';orderSubmissionLocked=false;const button=$('btn-confirm-order');button.disabled=false;button.textContent='Confirmar por WhatsApp';}
function getCheckoutOrderId(){if(currentCheckoutOrderId)return currentCheckoutOrderId;const now=new Date();const stamp=[now.getFullYear(),...([now.getMonth()+1,now.getDate(),now.getHours(),now.getMinutes(),now.getSeconds()].map(x=>String(x).padStart(2,'0')))].join('');currentCheckoutOrderId=`DB-${stamp}-${Math.random().toString(36).slice(2,7).toUpperCase()}`;return currentCheckoutOrderId;}
function normalizePhone(value){return String(value||'').replace(/[^0-9]/g,'');}
function calculateTwoPayments(total){const payNow=Math.ceil(total/2);return {payNow,payOnDelivery:total-payNow};}
function getDiscountBase(code){if(code==='PREVENTA')return cart.filter(x=>x.size==='A5').reduce((sum,x)=>sum+x.total,0);if(code==='COLEGA'){return cart.length===2?[...cart].sort((a,b)=>a.coursePrice-b.coursePrice||a.total-b.total)[0].total:0;}return cart.reduce((sum,x)=>sum+x.total,0);}
function getCartBreakdown(){const subtotal=cart.reduce((sum,x)=>sum+x.total,0), couponBase=appliedDiscount.percent>0?getDiscountBase(appliedDiscount.code):0, discountAmount=Math.round(couponBase*appliedDiscount.percent/100);return {subtotal,discountableSubtotal:subtotal,nonDiscountableSubtotal:0,shirtSubtotal:0,stationerySubtotal:0,couponBase,discountAmount,finalTotal:Math.max(0,subtotal-discountAmount)};}
function couponMessage(message,success){$('coupon-msg').textContent=message;$('coupon-msg').className=message?(success?'success-text':'error-text'):'';}
function couponError(code){if(!cart.length)return 'Agregá un calificador al pedido.';if(code==='PREVENTA'&&!cart.some(x=>x.size==='A5'))return 'PREVENTA es válido únicamente para calificadores A5.';if(code==='COLEGA'&&cart.length!==2)return 'COLEGA requiere exactamente dos calificadores.';return '';}
function revalidateCoupon(){if(!appliedDiscount.code)return false;const error=couponError(appliedDiscount.code);if(error){appliedDiscount=emptyDiscount();$('coupon-code-input').value='';couponMessage(error,false);return true;}return false;}
function describeCoupon(){if(!appliedDiscount.code)return;const {code,percent,isTwoPayments}=appliedDiscount,b=getCartBreakdown();couponMessage(isTwoPayments?'Código DOSPAGOS aplicado: abonás 50% ahora y el 50% restante al momento de la entrega.':code==='PREVENTA'?`PREVENTA: ${percent}% solo sobre los calificadores A5 y sus adicionales. Ahorrás ${money(b.discountAmount)}.`:code==='COLEGA'?`COLEGA: ${percent}% en el calificador de menor precio base y sus adicionales. Ahorrás ${money(b.discountAmount)}.`:`¡Código ${code} aplicado! Tenés ${percent}% de descuento. Ahorrás ${money(b.discountAmount)}.`,true);}
function clearCouponOnEdit(){const code=$('coupon-code-input').value.trim().toUpperCase();if(code===appliedDiscount.code)return;appliedDiscount=emptyDiscount();couponMessage(code?'Presioná Aplicar para validar el código.':'',false);renderCartItems();updateCartBar();}
function applyCoupon(){invalidateCheckoutOrder();const input=$('coupon-code-input'), code=input.value.trim().toUpperCase();input.value=code;appliedDiscount=emptyDiscount();
    if(!code)couponMessage('',false);
    else{const found=CATALOG?.coupons.find(c=>c.code===code),error=found?couponError(code):'El código seleccionado ya no está disponible.';if(error)couponMessage(error,false);else{appliedDiscount={code,percent:code==='DOSPAGOS'?0:found.discount,isTwoPayments:code==='DOSPAGOS'};describeCoupon();}}
    renderCartItems();updateCartBar();
}
function updateCartBar(){const b=getCartBreakdown();$('cart-float').classList.toggle('hidden',!cart.length);$('cart-count').textContent=`${cart.length} calificador${cart.length===1?'':'es'}`;$('cart-float-total').textContent=appliedDiscount.isTwoPayments?'Ahora: '+money(calculateTwoPayments(b.finalTotal).payNow):'Total: '+money(b.finalTotal);}
function renderCartItems(){
    const b=getCartBreakdown(), payment=calculateTwoPayments(b.finalTotal);
    $('cart-items-container').innerHTML=cart.length?cart.map((item,i)=>`<div class="cart-item"><div class="cart-item-title">${esc(item.title)}</div><button type="button" class="btn-remove" aria-label="Quitar calificador ${i+1}" onclick="removeFromCart(${i})">✕</button><div class="cart-item-details">${item.details.map(d=>`<div>• ${esc(d)}</div>`).join('')}</div><div class="cart-item-price">${money(item.total)}</div></div>`).join(''):'<p style="text-align:center;color:#777;padding:30px 0">Tu carrito está vacío.</p>';
    $('personal-data-section').style.display=cart.length?'block':'none';$('cart-subtotal').textContent=money(b.subtotal);$('cart-final-total').textContent=money(b.finalTotal);
    $('discount-row').style.display=b.discountAmount>0?'flex':'none';$('discount-label').textContent=appliedDiscount.code==='PREVENTA'?'PREVENTA (solo A5):':appliedDiscount.code==='COLEGA'?'COLEGA:':'Descuento:';$('cart-discount').textContent=`-${money(b.discountAmount)} (${appliedDiscount.percent}%)`;
    for(const id of ['payment-now-row','payment-delivery-row'])$(id).style.display=appliedDiscount.isTwoPayments&&cart.length?'flex':'none';$('payment-now-amount').textContent=money(payment.payNow);$('payment-delivery-amount').textContent=money(payment.payOnDelivery);
    $('btn-confirm-order').disabled=!cart.length||orderSubmissionLocked;describeCoupon();
}
function removeFromCart(index){cart.splice(index,1);invalidateCheckoutOrder();revalidateCoupon();if(!cart.length){appliedDiscount=emptyDiscount();$('coupon-code-input').value='';couponMessage('',false);}renderCartItems();updateCartBar();if(!cart.length)closeCartModal();}
        function queueOrderSave(payload) {
            const encoded = new URLSearchParams({ payload: JSON.stringify(payload) });
            try {
                if (navigator.sendBeacon && navigator.sendBeacon(PEDIDOS_API_URL, encoded)) return true;
            } catch (error) { console.warn('sendBeacon no pudo enviar el pedido:', error); }

            try {
                const frameName = `pedido-frame-${Date.now()}`;
                const iframe = document.createElement('iframe');
                iframe.name = frameName;
                iframe.style.display = 'none';
                document.body.appendChild(iframe);

                const form = document.createElement('form');
                form.method = 'POST';
                form.action = PEDIDOS_API_URL;
                form.target = frameName;
                form.style.display = 'none';

                const input = document.createElement('input');
                input.type = 'hidden';
                input.name = 'payload';
                input.value = JSON.stringify(payload);
                form.appendChild(input);
                document.body.appendChild(form);
                form.submit();

                setTimeout(() => { form.remove(); iframe.remove(); }, 15000);
                return true;
            } catch (error) {
                console.error('No se pudo enviar el pedido a la base:', error);
                return false;
            }
        }


function sendToWhatsApp(){
    if(!cart.length||orderSubmissionLocked)return;
    if(cart.some(item=>item.size==='A5'&&item.addons.some(a=>isWeekWithCalendar(a.name))&&!weekCourseAllowed(item.courseOption))){alert('Hay un calificador A5 con el adicional de semana y más de 10 cursos. Quitalo del carrito y volvé a configurarlo.');return;}
    const clientName=$('client-name').value.trim(),clientPhoneRaw=$('client-phone').value.trim(),clientPhoneDigits=normalizePhone(clientPhoneRaw),deliveryEnvio=$('del-envio'),deliveryPresencial=$('del-presencial'),errorMsg=$('data-error-msg');
    if(!clientName||clientPhoneDigits.length<8||(!deliveryEnvio.checked&&!deliveryPresencial.checked)){errorMsg.style.display='block';return;}
    errorMsg.style.display='none';if(revalidateCoupon()){renderCartItems();updateCartBar();alert('Revisá el código promocional antes de confirmar.');return;}
    const orderId=getCheckoutOrderId(),deliveryCode=deliveryEnvio.checked?'andreani':'isfd41',deliveryText=deliveryEnvio.checked?'Envío por ANDREANI (a cargo del comprador)':'Entrega Presencial en ISFD 41';
    let text='Hola Docentes Brown!\nQuiero realizar el siguiente pedido:\n\n';
    text+=`Pedido: *${orderId}*\n\n+ *MIS DATOS*\nNombre: ${clientName}\nCelular: ${clientPhoneRaw}\nEntrega: ${deliveryText}\n------------------------------\n\n+ *DETALLE DEL PEDIDO*\n`;
    cart.forEach((item,i)=>{text+=`*${i+1}. ${item.title}*\n`;item.details.forEach(d=>text+=`   ${d}\n`);text+=`   Precio: ${money(item.total)}\n\n`;});
    const breakdown=getCartBreakdown(), payment=appliedDiscount.isTwoPayments?calculateTwoPayments(breakdown.finalTotal):{payNow:breakdown.finalTotal,payOnDelivery:0};
    if(appliedDiscount.isTwoPayments){text+=`Código promocional: *DOSPAGOS*\n*TOTAL DEL PEDIDO: ${money(breakdown.finalTotal)}*\n*A PAGAR AHORA (50%): ${money(payment.payNow)}*\nSaldo al momento de la entrega: ${money(payment.payOnDelivery)}`;}
    else if(appliedDiscount.code){const scope=appliedDiscount.code==='PREVENTA'?'solo A5 y sus adicionales':appliedDiscount.code==='COLEGA'?'calificador de menor precio base y sus adicionales':'agenda y agregados';text+=`Subtotal: ${money(breakdown.subtotal)}\nCódigo promocional: *${appliedDiscount.code}*\nBase con descuento (${scope}): ${money(breakdown.couponBase)}\nDescuento (${appliedDiscount.percent}%): -${money(breakdown.discountAmount)}\n*TOTAL FINAL: ${money(breakdown.finalTotal)}*`;}
    else text+=`Código promocional: *Sin código*\n*TOTAL FINAL: ${money(breakdown.finalTotal)}*`;
    text+='\n\nQuedo a la espera para coordinar el pago. Gracias!';
    // Mantener el contrato de datos del Web App ya publicado. Tamaño e interior también
    // se guardan en los campos históricos para no cambiar la estructura de Pedidos.
    const orderPayload={orderId,createdAtClient:new Date().toISOString(),sourceUrl:window.location.href,
      customer:{fullName:clientName,phone:clientPhoneRaw,phoneDigits:clientPhoneDigits},delivery:{code:deliveryCode,label:deliveryText},
      coupon:{code:appliedDiscount.code,percent:appliedDiscount.percent,isTwoPayments:appliedDiscount.isTwoPayments,type:appliedDiscount.code==='PREVENTA'?'percentage-a5-only':appliedDiscount.code==='COLEGA'?'cheapest-agenda-with-addons':appliedDiscount.isTwoPayments?'two-payments':'percentage',discountAmount:breakdown.discountAmount,discountBase:breakdown.couponBase,validThrough:''},
      totals:{subtotal:breakdown.subtotal,discountableSubtotal:breakdown.discountableSubtotal,nonDiscountableSubtotal:0,shirtSubtotal:0,stationerySubtotal:0,discountAmount:breakdown.discountAmount,finalTotal:breakdown.finalTotal,payNow:payment.payNow,payOnDelivery:payment.payOnDelivery},
      items:cart.map((item,i)=>({title:item.title,details:item.details,total:item.total,discountableTotal:item.total,nonDiscountableTotal:0,size:item.size,theme:item.theme,interior:item.interior,coverModel:item.coverModel,courseOption:`${cart.length>1?(i+1)+'. ':''}${item.size} · ${item.courseOption}`,coursePrice:item.coursePrice,coverName:`${cart.length>1?(i+1)+'. ':''}${item.theme}${item.coverModel?' · '+item.coverModel:' · Tapa a coordinar'}${item.interior?' · Interior: '+item.interior:''}`,addons:item.addons.map(a=>({...a,name:cart.length>1?`${i+1}. ${a.name}`:a.name})),includesShirtPromo:false,shirtModel:'',shirtPrice:0,stationery:[],stationeryTotal:0})),whatsappMessage:text};
    if(!queueOrderSave(orderPayload)){alert('No pudimos enviar el pedido a la base. Revisá tu conexión e intentá nuevamente.');return;}
    orderSubmissionLocked=true;$('btn-confirm-order').disabled=true;$('btn-confirm-order').textContent='Pedido enviado · Abriendo WhatsApp…';
    // sendBeacon/iframe conserva el recorrido anterior. La aceptación del envío no implica confirmación del servidor.
    window.open(`https://wa.me/${WA_NUMBER}?text=${encodeURIComponent(text)}`,'_blank');
}
window.addEventListener('click',e=>{if(e.target===$('config-modal'))closeConfigModal();if(e.target===$('cart-modal-view'))closeCartModal();});
window.addEventListener('keydown',e=>{if(e.key==='Escape'){closeConfigModal();closeCartModal();}});
startPage();
