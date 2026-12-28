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
  var na = "—", pct = function (n) { return n == null ? na : (100*n).toFixed(2)+"%"; };
  var fmt = function (n) { return n == null ? na : n.toLocaleString("{{@locale}}"); };
  var names = { phase:t("ui.cache.phase"),
    batch:t("ui.cache.batch"),
    openingChange:t("ui.cache.opening-change"),
    root:t("ui.cache.root"),
    opening:t("ui.cache.opening-comparison"),
    scope:t("ui.cache.scope"),
    model:t("ui.cache.model"),
    provider:t("ui.cache.provider"),
    kind:t("ui.cache.purpose"),
    routine:t("ui.cache.routine"),
    prefix:t("ui.cache.prefix-changes"),
    cohort:t("ui.cache.matched-calls"),
    gap:t("ui.cache.request-gap"),
    reduction:t("ui.cache.context-reduction"),
    deployment:t("ui.cache.deployment-or-boot"),
    policy:t("ui.cache.cache-policy"),
    experiment:t("ui.cache.experiment-arm") };
  var terms = { noTools:t("ui.cache.no-tools"), comparable:t("ui.cache.term-comparable"),
    noPrior:t("ui.cache.term-noPrior"),
    uncompared:t("ui.cache.term-uncompared"),
    first:t("ui.cache.term-first"),
    later:t("ui.cache.term-later"),
    helper:t("ui.cache.term-helper"),
    unknown:t("ui.cache.term-unknown"),
    main:t("ui.cache.term-main"),
    routine:t("ui.cache.term-routine"),
    fork:t("ui.cache.term-fork"),
    delegate:t("ui.cache.term-delegate"),
    colleague:t("ui.cache.term-colleague"),
    other:t("ui.cache.term-other"),
    turn:t("ui.cache.term-turn"),
    summarize:t("ui.cache.term-summarize"),
    select:t("ui.cache.term-select") };
  var data, current, previous, metric="hit", dimension = "phase", picked = {}, token = 0;
  function cacheLabel(x) {
    return Object.hasOwn(terms,x) ? terms[x] : x;
  }
  function cacheOptions(list) { return list.map(function (value) { return {value:value,label:cacheLabel(value)}; }); }
  function cacheField(title) {
    var wrap = el("label","",title), node = el("input"); node.type="datetime-local"; node.step="1"; wrap.appendChild(node); controls.appendChild(wrap); return node;
  }
  box.appendChild(el("summary","",t("ui.cache.developer-diagnostics-compare-cache-by")));
  box.appendChild(el("p","why",t("ui.cache.independent-of-page-filters-blank")));
  var from=cacheField(t("ui.cache.from")), to=cacheField(t("ui.cache.until"));
  function cacheSetTime(node,ms) { node.value = new Date(ms-new Date(ms).getTimezoneOffset()*60000).toISOString().slice(0,19); }
  function cacheWindowAt(hours) {
    if (!current) return;
    var mid=Math.floor(current.firstSeen/1000)*1000;
    cacheSetTime(from,mid-hours*3600000); cacheSetTime(to,Math.min(Date.now(),mid+hours*3600000)); cacheRead();
  }
  controls.append(usageButton(t("ui.cache.apply"),cacheRead,"act"),usageButton(t("ui.cache.24h-from-first-record"),function(){cacheWindowAt(24);} ),
    usageButton("±72h",function(){cacheWindowAt(72);}),usageButton(t("ui.cache.reset"),function(){picked={}; from.value=to.value=""; current=previous=undefined; cacheRead();}));
  box.append(controls,filters,body);
  function cacheRead() {
    var request=++token, q=new URLSearchParams(picked); filters.replaceChildren();
    if (from.value) q.set("from",Date.parse(from.value));
    if (to.value) q.set("to",Date.parse(to.value));
    body.textContent=t("ui.cache.reading-usage");
    getJson("/api/cache-insights?"+q).then(function (got) {
      if (request!==token) return;
      data=got; cacheDraw();
    }).catch(function () { if (request===token) body.textContent=t("ui.cache.check-date-range-and-administrator"); });
  }
  function cacheSubset(build,key) { return build ? build.parts.filter(function(p){return p.key.startsWith(key+":");}) : []; }
  function cacheValue(row) { return row.key.slice(row.key.indexOf(":")+1); }
  function cacheDiff(a,b) { return !a || !b || a.hit==null || b.hit==null ? na : ((a.hit-b.hit)*100).toFixed(2)+t("ui.cache.points"); }
  function cacheTable(head,rows) {
    var scroll=el("div","cache-scroll"), grid=el("table"), title=el("tr");
    head.forEach(function(n){title.appendChild(el("th","",n));}); grid.appendChild(title);
    rows.forEach(function (cells) {
      var tr=el("tr"); cells.forEach(function (v) { var td=el("td"); if(v instanceof Node) td.appendChild(v); else td.textContent=v; tr.appendChild(td); }); grid.appendChild(tr);
    });
    scroll.appendChild(grid); body.appendChild(scroll);
  }
  function cacheDraw() {
    body.replaceChildren(); filters.replaceChildren();
    var builds=data.builds, keys=builds.map(function(b){return b.key;});
    var known=builds.filter(function(b){return b.key!=="unknown";});
    current=builds.find(function(b){return current && b.key===current.key;}) || known[0] || builds[0];
    if (previous!==null) previous=builds.find(function(b){return previous && b.key===previous.key && b!==current;}) || known.find(function(b){return b!==current;});
    if (!current) { body.textContent=t("ui.cache.no-calls-reset-filters-to"); return; }
    filters.appendChild(usageSelect("cache-current",t("ui.cache.build"),current.key,cacheOptions(keys),function(k){current=builds.find(function(b){return b.key===k;});cacheDraw();}));
    if (builds.length>1) filters.appendChild(usageSelect("cache-base",t("ui.cache.baseline"),
      previous ? previous.key : "",cacheOptions([""].concat(keys.filter(function(k){return k!==current.key;}))),function(k){previous=k?builds.find(function(b){return b.key===k;}):null;cacheDraw();}));
    ["provider","model","scope","phase","routine","deployment"].forEach(function(k){
      var list=Array.from(new Set(builds.flatMap(function(b){return cacheSubset(b,k).map(cacheValue);})));
      if (!list.length && !picked[k]) return;
      filters.appendChild(usageSelect("cache-"+k,names[k],picked[k]||"",[{value:"",label:t("ui.cache.all")}].concat(cacheOptions(list)),function(v){if(v) picked[k]=v; else delete picked[k];cacheRead();}));
    });
    if (data.cut || data.damaged || data.invalidDates || data.coarse) body.appendChild(el("p","why",
      (data.cut?t("ui.cache.earlier-history-truncated"):"")+(data.damaged?t("ui.cache.some-records-unreadable"):"")+
      t("ui.cache.calls-in-15-minute-buckets")+fmt(data.coarse)+t("ui.cache.invalid-dates")+fmt(data.invalidDates)));
    body.appendChild(el("p","why",t("ui.cache.times-show-first-and-last")));
    if (data.builds.some(function(b){return b.key==="unknown";})) {
      var missing=data.builds.find(function(b){return b.key==="unknown";});
      body.appendChild(el("p","why",t("ui.cache.unknown-build-counted-separately")+fmt(missing.calls)+t("ui.cache.calls")));
    }
    var hit=t("ui.cache.hit"), miss=t("ui.cache.miss"), count=t("ui.cache.calls-label"), coverage=t("ui.cache.coverage");
    cacheTable([t("ui.cache.build-and-records"),count,t("ui.cache.inferred"),hit,coverage,t("ui.cache.reads"),t("ui.cache.known-input"),t("ui.cache.all-input"),t("ui.cache.writes"),miss,t("ui.cache.miss-turn"),t("ui.cache.cost-work")],
      [current,previous].filter(Boolean).map(function(b){
        var title=el("div","",cacheLabel(b.key));title.appendChild(el("small","",new Date(b.start).toLocaleString()+" – "+new Date(b.end).toLocaleString()));
        return [title,fmt(b.calls),fmt(b.inferred),pct(b.hit),pct(b.coverage),b.knownCalls?fmt(b.read):na,fmt(b.known),fmt(b.input),
          b.writeCalls===b.calls?fmt(b.writes):na,b.knownCalls?fmt(b.miss):na,
          b.turns && b.knownCalls===b.calls && !b.unlinkedTurns ? fmt(Math.round(b.miss/b.turns)) : na,b.roots && !b.unpriced && !b.unlinked ? (b.cost/b.roots).toFixed(4) : na];
      }));
    body.appendChild(el("p","why",t("ui.cache.cost-per-work-uses-current")));
    var tracks=[current,previous].filter(Boolean), metrics={hit:hit,first:t("ui.cache.first-call-hit"),miss:miss,unit:t("ui.cache.miss-turn"),cost:t("ui.cache.cost-work")};
    var sources={person:t("ui.cache.person"), job:t("ui.cache.job"), schedule:t("ui.cache.schedule"), fork:terms.fork,
      teammate:t("ui.cache.teammate"), resume:t("ui.cache.resume"), goal:t("ui.cache.goal"),
      integration:t("ui.cache.integration"), host:t("ui.cache.host"), unknown:terms.unknown, later:terms.later, helper:terms.helper};
    var rows=[];
    Object.keys(sources).forEach(function(source){
      tracks.forEach(function(b){
        var part=b.parts.find(function(p){return p.key==="cause:"+source;});
        if (!part || !part.calls) return;
        var name=el("div","",sources[source]); name.appendChild(el("small","",cacheLabel(b.key)));
        rows.push([name,fmt(part.calls),fmt(Math.round(part.input/part.calls)),
          part.knownCalls===part.calls?fmt(Math.round(part.miss/part.calls)):na,pct(part.hit),pct(part.coverage),fmt(part.input),
          fmt(part.sampleCount),fmt(part.p50),fmt(part.p95)]);
      });
    });
    if (rows.length) {
      cacheTable([t("ui.cache.by-cause"),count,t("ui.cache.input-call"),t("ui.cache.miss-call"),hit,coverage,t("ui.cache.all-input"),
        t("ui.cache.sample"),t("ui.cache.median"),t("ui.cache.p95")],rows);
      body.appendChild(el("p","why",t("ui.cache.cause-note")+" "+t("ui.cache.distribution-note")));
    }
    var timeline=el("div","usage-line");
    timeline.appendChild(usageSelect("cache-metric",t("ui.cache.hourly"),metric,Object.keys(metrics).map(function(k){return {value:k,label:metrics[k]};}),function(k){metric=k;cacheDraw();}));
    tracks.forEach(function(b,i){
      var key=el("small","",b.key+" · "+new Date(b.firstSeen).toLocaleString());key.style.color=i?"var(--u-routine)":"var(--u-request)";timeline.appendChild(key);
    });
    body.appendChild(timeline);
    var series=tracks.flatMap(function(b,i){
      return cacheSubset(b,metric==="first"?"openingHour":"hour").map(function(r){
        var score=metric==="unit" ? (r.turns && r.knownCalls===r.calls && !r.unlinkedTurns?r.miss/r.turns:null) :
          metric==="cost" ? (r.roots && !r.unpriced && !r.unlinked?r.cost/r.roots:null) : metric==="first"?r.hit:metric==="miss" && !r.known?null:r[metric];
        return {r:r,value:score,i:i,key:b.key};
      });
    }).sort(function(a,b){return a.r.start-b.r.start;});
    var ratio=metric==="hit" || metric==="first", max=ratio?1:series.reduce(function(m,p){return Math.max(m,p.value||0);},0)||1;
    var note=el("p","why",t("ui.cache.active-hours-only-color-indicates"));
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
    line.appendChild(usageSelect("cache-group",t("ui.cache.break-down-by"),dimension,Object.keys(names).map(function(k){return {value:k,label:names[k]};}),function(k){dimension=k;cacheDraw();}));
    body.appendChild(line);
    var rows=cacheSubset(current,dimension), base=new Map(cacheSubset(previous,dimension).map(function(p){return [p.key,p];}));
    if (dimension==="cohort") {
      rows=rows.filter(function(p){return base.has(p.key);});
      var n=0,a=0,b=0;
      rows.forEach(function(p){var old=base.get(p.key); if(old.hit!=null && p.hit!=null){n+=p.known;a+=p.read;b+=old.hit*p.known;}});
      body.appendChild(el("p","why",t("ui.cache.matched-provider-model-scope-routine")+
        pct(current.known?n/current.known:null)+" · "+pct(n?a/n:null)+t("ui.cache.versus")+pct(n?b/n:null)+(n?" · Δ "+(100*(a-b)/n).toFixed(2)+t("ui.cache.points"):"")));
    }
    if(dimension==="opening") body.appendChild(el("p","why",t("ui.cache.opening-calls-only-without-a")));
    if(dimension==="prefix") body.appendChild(el("p","why",t("ui.cache.each-combination-counts-once-prefix")));
    if(!rows.length) body.appendChild(el("p","why",t("ui.cache.no-comparable-records")));
    var detail=el("div"), extra={batch:t("ui.cache.batch-note"),root:t("ui.cache.root-note"),openingChange:t("ui.cache.opening-note")};
    var distribution=Object.hasOwn(extra,dimension);
    var head=[names[dimension],count];
    if (distribution) {
      body.appendChild(el("p","why",extra[dimension]));
      head.push(t("ui.cache.sample"),t("ui.cache.median"),t("ui.cache.p95"));
      if (dimension==="batch") head.push(t("ui.cache.tool-count"),t("ui.cache.tool-chars"));
      if (dimension==="root") head.push(t("ui.cache.price"),t("ui.cache.output"));
      head.push(t("ui.cache.all-input"));
    }
    head.push(hit);
    if (dimension!=="root") head.push(t("ui.cache.baseline-label"),"Δ");
    head.push(coverage,miss,t("ui.cache.miss-share"),t("ui.cache.example"));
    cacheTable(head,rows.map(function(r){
      var old=base.get(r.key), e=r.example, open=e?usageButton(t("ui.cache.turn")+e.turnId.slice(0,8),function(){
        var calls=el("button","act",t("ui.next.calls.open")), panel=el("div","call-records"); panel.hidden=true;
        calls.onclick=function(){showModelCalls(calls,e,e.agentId);};detail.replaceChildren(calls,panel);calls.click();detail.scrollIntoView({block:"nearest"});
      }):na;
      var key=cacheValue(r), label=dimension==="prefix" ? key : cacheLabel(key);
      if (dimension==="root" && key!=="unknown") label=t("ui.cache.task-number")+key;
      if (dimension==="batch" && key.startsWith("tools/")) label=key.slice(6);
      var cells=[label,fmt(r.calls)];
      if (distribution) {
        cells.push(fmt(r.sampleCount),fmt(r.p50),fmt(r.p95));
        if (dimension==="batch") cells.push(r.toolCalls?fmt(r.toolCalls):na,r.toolCalls?fmt(r.resultChars):na);
        if (dimension==="root") cells.push(r.unpriced || r.unlinked ? na : r.cost.toFixed(4),fmt(r.output));
        cells.push(fmt(r.input));
      }
      cells.push(pct(r.hit));
      if (dimension!=="root") cells.push(pct(old && old.hit),cacheDiff(r,old));
      cells.push(pct(r.coverage),r.knownCalls?fmt(r.miss):na,pct(r.knownCalls && current.miss?r.miss/current.miss:null),open);
      return cells;
    }));
    body.appendChild(detail);
  }
  box.ontoggle=function(){if(box.open)cacheRead();};
  spend.cacheReport=box; return box;
}
`;
