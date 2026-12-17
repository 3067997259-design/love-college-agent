// Standalone, offline review sheet. Only deterministic synthetic inputs
// and aggregate simulator counts are placed on the page.
const escape = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')

export function reviewPage(kit, result) {
  const marks = ['01', '02', '03', '04', '05', '06', '07']
  const overview = [['合成订单', result.newOrders], ['原图复领', result.reclaimedByGet],
    ['发送前拦截', result.withheld], ['真实外发', result.realModelActions]]
  const cards = kit.cards.map((card, i) => {
    const ctx = Object.entries(card.payload.context).map(([k, v]) =>
      '<span><small>' + escape(k) + '</small> ' + escape(v) + '</span>').join('')
    const data = '<details><summary>查看请求与摘要</summary><pre>' + escape(JSON.stringify(card.payload, null, 2)) +
      '</pre><p class="mono">请求 SHA-256<br>' + escape(card.bodyHash) + '<br>场景 SHA-256<br>' + escape(card.sceneHash) + '</p></details>'
    return '<article><div class="number">' + marks[i] + '</div><div class="item"><h3>' + escape(card.title) + '</h3><p>' +
      escape(card.payload.request) + '</p><div class="chips">' + ctx + '</div><p class="note">' + escape(card.observation) + '</p>' +
      data + '</div><a href="requests/' + card.id + '.json" download>取 JSON<small>' + card.bytes + ' B</small></a></article>'
  })
  const section = (id, title, note, from, to) => '<section><h2 id="' + id + '">' + title +
    '</h2><p>' + note + '</p>' + cards.slice(from, to).join('') + '</section>'
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>世界书 · 画室联调前的七张样单</title>' +
    '<style>' + styles + '</style></head><body><main><header><div class="eyebrow">LCA　/　V04　　离线演练</div>' +
    '<h1>画室联调前的七张样单</h1><p>合成事件与回环模拟服务 · 协议 ' + escape(kit.protocol) +
    '。本页没有发送按钮。真实订单、模型计费和画面质量均未验收。</p><div class="metrics">' +
    overview.map(([label, n]) => '<div><strong>' + n + '</strong>' + label + '</div>').join('') +
    '</div></header><nav><a href="#coast">换版与复领</a><a href="#paper">书签与时间</a><a href="#faces">双向视角</a><a href="#stop">停止条件</a></nav>' +
    '<aside><b>先看原单</b>　试跑与发布后的下单可能分别计费。新单须另行确认版本、工作流和预算。已有运行号只查询或复领。缺回执时先核对画室记录，不补发。</aside>' +
    section('coast', '一　同一片海岸', '两张正文完全相同。换版后按原号领回旧图，回滚后再核对两张原件。模拟器另外丢失一次受理回执，重投 0 次。', 0, 2) +
    section('paper', '二　书签与时间', '先记下眼睛看到的位置、圆孔与折痕，再和卡片对照。三张各自独立，无需自动连跑。', 2, 5) +
    section('faces', '三　谁在看谁', '仅供工作流预演。确认外发表、别名、参考归属和授权之后再决定能否发单。', 5, 7) +
    '<section><h2 id="stop">四　哪些情况应当停下</h2><p>以下三项没有请求文件。保留原场景，继续使用现有画页。</p><ul>' +
    kit.blocked.map(row => '<li>' + escape(row.title) + '　<code>' + escape(row.reason) + '</code></li>').join('') +
    '</ul><p>核单时先配对本机请求、键摘要、运行号、发布号，再比对交付文件与尺寸。一张图可能对应多次外部动作，费用留待单独核实。候选采用由你决定。</p></section>' +
    '<footer>本次样单摘要 <code>' + escape(kit.kitHash) + '</code></footer></main></body></html>'
}

const styles = 'html{background:#f3eee5;color:#292d3e;line-height:1.7;font-family:"Microsoft YaHei UI",sans-serif;scroll-padding:1.4rem}' +
  '*{box-sizing:border-box}body,h1,h2,h3,p{margin:0}main{max-width:986px;padding:48px 34px;margin:auto}' +
  'h1,h2,h3,strong,b{font-family:"Noto Serif CJK SC","Songti SC",SimSun,serif}h1{font-size:clamp(1.75rem,5vw,2.6rem);letter-spacing:.04em;margin:3px 0 8px}' +
  'h2{font-size:1.55rem;color:#30354b}header p,section>p,footer{color:#575958}.eyebrow,.number{font-size:.86rem;letter-spacing:.12em;color:#823f2e;font-weight:bold}' +
  '.metrics{margin-top:24px;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));border-block:1px solid #cfc4b5;color:#575958}' +
  '.metrics div{padding:12px 0}.metrics strong{font-size:1.86rem;display:inline-block;margin-right:12px;color:#1b6058}' +
  'nav{display:flex;flex-wrap:wrap;gap:10px 24px;margin:17px 0}a,summary{color:#853d27;text-underline-offset:4px}a:focus-visible,summary:focus-visible{outline:3px solid #137264}' +
  'aside{padding:14px 18px;border-left:3px solid #a55d44;background:#fbf8f2}section{margin:42px 0 26px}section>p{margin:7px 0 14px}' +
  'article{display:flex;align-items:flex-start;gap:18px;background:#fffdf9;margin-top:10px;padding:24px;border:1px solid #ded4c6;break-inside:avoid}' +
  '.item{flex:1;min-width:0}h3{font-size:1.22rem;margin-bottom:7px}article a{white-space:nowrap;text-align:right}.number{padding-top:4px;font:1rem/1.7 Georgia,serif}' +
  'small{font:12px monospace;color:#53675f}a small{display:block;margin-top:6px}.chips{display:flex;gap:6px;flex-wrap:wrap;margin:14px 0}' +
  '.chips span{background:#e9f1ea;color:#194b44;padding:2px 9px;font-size:14px}.note{color:#515858;font-size:15px}summary{font-size:14px;cursor:pointer;margin-top:12px}' +
  'code,pre,.mono{font:13px/1.65 Consolas,monospace;overflow-wrap:anywhere;white-space:pre-wrap}pre{background:#f6f3ed;padding:12px}' +
  'footer{font-size:.9rem;border-top:1px solid #c9bfb1;padding-top:16px}@media(max-width:620px){main{padding:24px 16px}.metrics{grid-template-columns:1fr 1fr}' +
  'article{padding:14px;gap:8px;display:grid;grid-template-columns:1fr auto}.number{grid-row:1}.item{grid-row:2;grid-column:1/3}article a{grid-column:2}a small{display:inline;margin-left:8px}}'
