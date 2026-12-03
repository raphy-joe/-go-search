'use strict';

window.QueryRange = (() => {
  const select=document.querySelector('[data-query-range]');
  const from=document.querySelector('[data-date-from]');
  const to=document.querySelector('[data-date-to]');
  const params=new URLSearchParams(location.search);
  const day=date=>`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
  function set(mode) {
    if(!select)return;
    select.value=['recent','all','custom'].includes(mode)?mode:'recent';
    for(const input of [from,to]) {
      input.setCustomValidity('');
      input.hidden=select.value!=='custom';input.required=select.value==='custom';
    }
    const chip=document.querySelector('.page-chip');
    if(chip)chip.textContent=select.options[select.selectedIndex].textContent;
  }
  if(select) {
    const today=new Date(),past=new Date(today);past.setFullYear(past.getFullYear()-2);
    from.value=params.get('dateFrom')||day(past);to.value=params.get('dateTo')||day(today);
    set(params.get('range') || (params.has('dateFrom')?'custom':'recent'));
    select.addEventListener('change',()=>set(select.value));
    for(const input of [from,to]) input.addEventListener('input',()=>from.setCustomValidity(''));
  }
  function read() {
    const today=new Date(),past=new Date(today);past.setFullYear(past.getFullYear()-2);
    const mode=select?.value || 'recent';
    const dateFrom=mode==='all'?'0001-01-01':mode==='custom'?from.value:day(past);
    const dateTo=mode==='custom'?to.value:day(today);
    if(from) {from.setCustomValidity(dateFrom>dateTo?'开始日期不能晚于结束日期':'');if(!from.reportValidity())return null;}
    window.PageView?.update({range:mode,dateFrom,dateTo});
    return {dateFrom,dateTo,label:mode==='all'?'全部历史':`${dateFrom} - ${dateTo}`};
  }
  return {read,set};
})();
