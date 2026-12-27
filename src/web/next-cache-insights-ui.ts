export const CACHE_INSIGHTS_CSS = `
.cache-report { padding: 14px; border: 1px solid var(--line); border-radius: 12px; margin: 16px 0; min-width: 0; }
.cache-report summary { cursor:pointer; font-weight:600; }
.cache-report .usage-line { margin:12px 0; }
.cache-report .cache-scroll { overflow:auto; max-height:440px; margin-top:12px; }
.cache-report table { border-collapse: collapse; width:100%; font-size:13px; font-variant-numeric:tabular-nums; }
.cache-report td,.cache-report th { text-align:right; padding:8px; border-bottom:1px solid var(--line); white-space:nowrap; }
.cache-report :is(td,th):first-child { text-align:left; white-space:normal; min-width:10em; overflow-wrap:anywhere; }
.cache-report td small { display:block; color:var(--muted); }
.cache-report .cache-scroll th { background:var(--rail); position:sticky; top:0; }
.cache-report .cache-bars { display:flex; align-items:end; gap:2px; height:82px; overflow-x:auto; margin:12px 0; }
.cache-bars button { min-width:6px; flex:1; padding:0; border:0; background:var(--u-request); border-radius:3px 3px 0 0; }
.cache-bars button:hover,.cache-bars button:focus { background:var(--u-routine); }
`;

export const CACHE_INSIGHTS_JS = `
function cacheInsights() {
  if (spend.cacheReport) return spend.cacheReport;
  var box = el("details","cache-report"), body = el("div"), controls = el("div","usage-line"), filters = el("div","usage-line");
  var zh = "{{@locale}}" === "zh", say = function (a,b) { return zh ? a : b; };
  var na = "—", pct = function (n) { return n == null ? na : (100*n).toFixed(2)+"%"; };
  var fmt = function (n) { return n == null ? na : n.toLocaleString("{{@locale}}"); };
  var names = { phase:say("请求阶段","Phase"), opening:say("首调可比性","Opening comparison"), scope:say("会话类型","Scope"), model:say("模型","Model"), provider:say("服务商","Provider"),
    kind:say("用途","Purpose"), routine:say("定时任务","Routine"), prefix:say("前缀变化","Prefix changes"), cohort:say("同类调用","Matched calls"),
    gap:say("请求间隔","Request gap"), reduction:say("上下文压缩","Context reduction"),
    deployment:say("部署或启动","Deployment or boot"), policy:say("缓存策略","Cache policy"), experiment:say("实验组","Experiment arm") };
  var terms = { comparable:"有跨回合对照", noPrior:"无前序样本", uncompared:"缺少可比明细", first:"首个请求", later:"后续请求", helper:"辅助调用", unknown:"未知", main:"主对话", routine:"定时任务", fork:"子任务",
    delegate:"委派", colleague:"同事", other:"其他", turn:"回合推理", summarize:"压缩", select:"选择" };
  var data, current, previous, metric="hit", dimension = "phase", picked = {}, token = 0;
  function label(x) {
    if (zh && Object.hasOwn(terms,x)) return terms[x];
    return x==="noPrior"?"No preceding sample":x==="uncompared"?"No comparable detail":x==="comparable"?"Across turns":x;
  }
  function options(list) { return list.map(function (value) { return {value:value,label:label(value)}; }); }
  function field(title) {
    var wrap = el("label","",title), node = el("input"); node.type="datetime-local"; node.step="1"; wrap.appendChild(node); controls.appendChild(wrap); return node;
  }
  box.appendChild(el("summary","",say("开发者诊断 · 按版本比较缓存","Developer diagnostics · Compare cache by build")));
  box.appendChild(el("p","why",say("独立于用量页筛选。留空使用全部留存数据，时间按本地时区，结束时刻不计入。","Independent of page filters. Blank dates use all retained data. Local time, end excluded.")));
  var from=field(say("开始","From")), to=field(say("结束","Until"));
  function setTime(node,ms) { node.value = new Date(ms-new Date(ms).getTimezoneOffset()*60000).toISOString().slice(0,19); }
  function windowAt(hours) {
    if (!current) return;
    var mid=Math.floor(current.firstSeen/1000)*1000;
    setTime(from,mid-hours*3600000); setTime(to,Math.min(Date.now(),mid+hours*3600000)); read();
  }
  controls.append(usageButton(say("查询","Apply"),read,"act"),usageButton(say("首条记录前后 24h","±24h from first record"),function(){windowAt(24);} ),
    usageButton("±72h",function(){windowAt(72);}),usageButton(say("重置","Reset"),function(){picked={}; from.value=to.value=""; current=previous=null; read();}));
  box.append(controls,filters,body);
  function read() {
    var request=++token, q=new URLSearchParams(picked); filters.replaceChildren();
    if (from.value) q.set("from",Date.parse(from.value));
    if (to.value) q.set("to",Date.parse(to.value));
    body.textContent=say("正在汇总…","Reading usage…");
    getJson("/api/cache-insights?"+q).then(function (got) {
      if (request!==token) return;
      data=got; draw();
    }).catch(function () { if (request===token) body.textContent=say("无法读取，请检查时间范围及管理员权限。","Check date range and administrator access."); });
  }
  function subset(build,key) { return build ? build.parts.filter(function(p){return p.key.startsWith(key+":");}) : []; }
  function value(row) { return row.key.slice(row.key.indexOf(":")+1); }
  function diff(a,b) { return !a || !b || a.hit==null || b.hit==null ? na : ((a.hit-b.hit)*100).toFixed(2)+" pp"; }
  function table(head,rows) {
    var scroll=el("div","cache-scroll"), grid=el("table"), title=el("tr");
    head.forEach(function(n){title.appendChild(el("th","",n));}); grid.appendChild(title);
    rows.forEach(function (cells) {
      var tr=el("tr"); cells.forEach(function (v) { var td=el("td"); if(v instanceof Node) td.appendChild(v); else td.textContent=v; tr.appendChild(td); }); grid.appendChild(tr);
    });
    scroll.appendChild(grid); body.appendChild(scroll);
  }
  function draw() {
    body.replaceChildren(); filters.replaceChildren();
    var builds=data.builds, keys=builds.map(function(b){return b.key;});
    var known=builds.filter(function(b){return b.key!=="unknown";});
    current=builds.find(function(b){return current && b.key===current.key;}) || known[0] || builds[0];
    previous=builds.find(function(b){return previous && b.key===previous.key && b!==current;}) || known.find(function(b){return b!==current;});
    if (!current) { body.textContent=say("没有符合条件的调用，请重置筛选。","No calls. Reset filters to try again."); return; }
    filters.appendChild(usageSelect("cache-current",say("版本","Build"),current.key,options(keys),function(k){current=builds.find(function(b){return b.key===k;});draw();}));
    if (builds.length>1) filters.appendChild(usageSelect("cache-base",say("参照","Baseline"),
      previous ? previous.key : "",options([""].concat(keys.filter(function(k){return k!==current.key;}))),function(k){previous=builds.find(function(b){return b.key===k;});draw();}));
    ["provider","model","scope","phase","routine","deployment"].forEach(function(k){
      var list=Array.from(new Set(builds.flatMap(function(b){return subset(b,k).map(value);})));
      if (!list.length && !picked[k]) return;
      filters.appendChild(usageSelect("cache-"+k,names[k],picked[k]||"",[{value:"",label:say("全部","All")}].concat(options(list)),function(v){if(v) picked[k]=v; else delete picked[k];read();}));
    });
    if (data.cut || data.damaged || data.invalidDates || data.coarse) body.appendChild(el("p","why",
      (data.cut?say("早期记录不完整。","Earlier history truncated. "):"")+(data.damaged?say("部分记录损坏。","Some records unreadable. "):"")+
      say("按 15 分钟归档的调用 ","Calls in 15-minute buckets ")+fmt(data.coarse)+say("，无效时间记录 "," · Invalid dates ")+fmt(data.invalidDates)));
    body.appendChild(el("p","why",say("时间为所选范围内首末记录。旧调用按回合起始版本推断，无法关联的单列。未命中包含写入，未知读数不补零。","Times show first and last records in range. Older calls use turn builds when available. Misses include writes. Unknown reads are excluded.")));
    if (data.builds.some(function(b){return b.key==="unknown";})) {
      var missing=data.builds.find(function(b){return b.key==="unknown";});
      body.appendChild(el("p","why",say("版本未知，另计 ","Unknown build, counted separately · ")+fmt(missing.calls)+say(" 次调用"," calls")));
    }
    var hit=say("命中率","Hit"), miss=say("未命中","Miss"), count=say("调用","Calls"), coverage=say("覆盖率","Coverage");
    table([say("版本与记录时间","Build and records"),count,say("推断","Inferred"),hit,coverage,say("读命中","Reads"),say("已知输入","Known input"),say("总输入","All input"),say("写入","Writes"),miss,say("每回合未命中","Miss / turn"),say("每任务费用","Cost / work")],
      [current,previous].filter(Boolean).map(function(b){
        var title=el("div","",label(b.key));title.appendChild(el("small","",new Date(b.start).toLocaleString()+" – "+new Date(b.end).toLocaleString()));
        return [title,fmt(b.calls),fmt(b.inferred),pct(b.hit),pct(b.coverage),fmt(b.read),fmt(b.known),fmt(b.input),fmt(b.writes),fmt(b.miss),
          b.turns && b.knownCalls===b.calls && !b.unlinkedTurns ? fmt(Math.round(b.miss/b.turns)) : na,b.roots && !b.unpriced && !b.unlinked ? b.cost.toFixed(4) : na];
      }));
    body.appendChild(el("p","why",say("每任务费用按当前费率估算。计价或任务关联不完整时留空。","Cost per work uses current rates and requires complete pricing and task links.")));
    var tracks=[current,previous].filter(Boolean), metrics={hit:hit,first:say("首调命中率","First call hit"),miss:miss,unit:say("每回合未命中","Miss / turn"),cost:say("每任务费用","Cost / work")};
    var timeline=el("div","usage-line");
    timeline.appendChild(usageSelect("cache-metric",say("每小时","Hourly"),metric,Object.keys(metrics).map(function(k){return {value:k,label:metrics[k]};}),function(k){metric=k;draw();}));
    tracks.forEach(function(b,i){
      var key=el("small","",b.key+" · "+new Date(b.firstSeen).toLocaleString());key.style.color=i?"var(--u-routine)":"var(--u-request)";timeline.appendChild(key);
    });
    body.appendChild(timeline);
    var series=tracks.flatMap(function(b,i){
      return subset(b,metric==="first"?"openingHour":"hour").map(function(r){
        var score=metric==="unit" ? (r.turns && r.knownCalls===r.calls && !r.unlinkedTurns?r.miss/r.turns:null) :
          metric==="cost" ? (r.roots && !r.unpriced && !r.unlinked?r.cost/r.roots:null) : metric==="first"?r.hit:metric==="miss" && !r.known?null:r[metric];
        return {r:r,value:score,i:i,key:b.key};
      });
    }).sort(function(a,b){return a.r.start-b.r.start;});
    var ratio=metric==="hit" || metric==="first", max=ratio?1:series.reduce(function(m,p){return Math.max(m,p.value||0);},0)||1;
    var note=el("p","why",say("仅显示有调用的时段，颜色对应版本。点柱查看明细。","Active hours only. Color indicates build. Select a bar for details."));
    var bars=el("div","cache-bars");
    series.forEach(function(p){
      var desc=p.key+" · "+new Date(p.r.start).toLocaleString()+" · "+metrics[metric]+" "+(ratio?pct(p.value):fmt(p.value))+" · "+coverage+" "+pct(p.r.coverage);
      var bar=usageButton("",function(){note.textContent=desc;},"cache-bar"); bar.title=desc;bar.setAttribute("aria-label",desc);
      bar.style.height=Math.max(3,(p.value||0)*100/max)+"%";if(p.value==null)bar.style.opacity=".25";
      if(p.i)bar.style.background="var(--u-routine)";
      bar.onfocus=bar.onmouseenter=function(){note.textContent=desc;};bars.appendChild(bar);
    });
    body.append(note,bars); bars.scrollLeft=bars.scrollWidth;
    var line=el("div","usage-line");
    line.appendChild(usageSelect("cache-group",say("下钻","Break down by"),dimension,Object.keys(names).map(function(k){return {value:k,label:names[k]};}),function(k){dimension=k;draw();}));
    body.appendChild(line);
    var rows=subset(current,dimension), base=new Map(subset(previous,dimension).map(function(p){return [p.key,p];}));
    if (dimension==="cohort") {
      rows=rows.filter(function(p){return base.has(p.key);});
      var n=0,a=0,b=0;
      rows.forEach(function(p){var old=base.get(p.key); if(old.hit!=null && p.hit!=null){n+=p.known;a+=p.read;b+=old.hit*p.known;}});
      body.appendChild(el("p","why",say("匹配服务商、模型、会话、任务、阶段、用途和输入长度档。按所选版本输入加权，匹配覆盖 ","Matched provider, model, scope, routine, phase, purpose and input size. Current input weights. Matched share ")+
        pct(current.known?n/current.known:null)+" · "+pct(n?a/n:null)+" vs "+pct(n?b/n:null)+(n?" · Δ "+(100*(a-b)/n).toFixed(2)+" pp":"")));
    }
    if(dimension==="opening") body.appendChild(el("p","why",say("只统计每个回合首个请求。没有前序样本时，无法判断前缀是否变化。","Opening calls only. Without a preceding sample a prefix change cannot be established.")));
    if(dimension==="prefix") body.appendChild(el("p","why",say("同次变化组合计一次。前缀差异只是观测，不能证明上游失效原因。","Each combination counts once. Prefix changes do not prove provider eviction.")));
    if(!rows.length) body.appendChild(el("p","why",say("没有可比较的数据","No comparable records")));
    var detail=el("div");
    table([names[dimension],count,hit,say("参照命中","Baseline"),"Δ",coverage,miss,say("占未命中","Miss share"),say("示例","Example")],rows.map(function(r){
      var old=base.get(r.key), e=r.example, open=e?usageButton(say("回合 ","Turn ")+e.turnId.slice(0,8),function(){
        var calls=el("button","act",t("ui.next.calls.open")), panel=el("div","call-records"); panel.hidden=true;
        calls.onclick=function(){showModelCalls(calls,e,e.agentId);};detail.replaceChildren(calls,panel);calls.click();detail.scrollIntoView({block:"nearest"});
      }):na;
      return [dimension==="prefix" ? value(r) : label(value(r)),fmt(r.calls),pct(r.hit),pct(old && old.hit),diff(r,old),pct(r.coverage),fmt(r.miss),pct(current.miss?r.miss/current.miss:null),open];
    }));
    body.appendChild(detail);
  }
  box.ontoggle=function(){if(box.open)read();};
  spend.cacheReport=box; return box;
}
`;
