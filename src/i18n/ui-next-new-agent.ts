/**
 * Making an agent on the rebuilt page (INV-2370): the three ways, the templates to pick from, and a
 * template file somebody sent. One word for what an agent is made from — a template — and one for
 * what makes several at once — a team template; the verbs are Create and Import (docs/glossary.md).
 */
export const UI_NEXT_NEW_AGENT: Record<string, readonly [string, string]> = {
  "ui.next.new.blank": ["空白智能体", "A blank agent"],
  "ui.next.new.blankWhy": ["你来写它的名字和职责。", "You write its name and what it does."],
  "ui.next.new.template": ["从模板新建", "From a template"],
  "ui.next.new.templateWhy": ["选一个模板。团队模板一次新建几个智能体。", "Pick a template. A team template makes several agents at once."],
  "ui.next.new.import": ["导入模板文件", "Import a template file"],
  "ui.next.new.importWhy": ["别人发给你的模板：一个 .json 或 .zip 文件。", "A template somebody sent you: a .json or a .zip file."],
  "ui.next.new.back": ["‹ 换一种方式", "‹ Another way"],
  "ui.next.new.all": ["全部", "All"],
  "ui.next.new.domain.engineering": ["研发", "Engineering"],
  "ui.next.new.domain.media": ["内容", "Content"],
  "ui.next.new.domain.data": ["数据", "Data"],
  "ui.next.new.domain.product": ["产品", "Product"],
  "ui.next.new.domain.sales": ["销售", "Sales"],
  "ui.next.new.domain.office": ["日常事务", "Everyday work"],
  "ui.next.new.domain.security": ["安全", "Security"],
  "ui.next.new.domain.other": ["其他", "Other"],
  "ui.next.new.team": ["团队模板", "Team template"],
  "ui.next.new.yours": ["你的模板 · 来自{agent} · v{version}", "Your template · from {agent} · v{version}"],
  "ui.next.new.skills": ["技能{n}", "Skills: {n}"],
  "ui.next.new.routines": ["例行任务{n}", "Routines: {n}"],
  "ui.next.new.needs": ["需要连接{list}", "Needs {list} connected"],
  "ui.next.new.createN": ["新建{n}个", "Create {n}"],
  "ui.next.new.choose": ["选择一个 .json 或 .zip 文件，或者把模板内容粘贴在下面。创建之前会先给你看它包含什么。", "Choose a .json or a .zip file, or paste the template below. You see what it holds before anything is made."],
  "ui.next.new.paste": ["把模板内容粘贴在这里", "Paste the template here"],
  "ui.next.new.read": ["读取", "Read it"],
  "ui.next.new.importGo": ["导入", "Import"],
  "ui.next.new.wrongKind": ["只能导入 .json 或 .zip 文件。", "Only a .json or a .zip file can be imported."],
  "ui.next.new.tooBig": ["这个文件超过 700 KB，页面上导入不了。请在命令行用 agentbox template import 导入。", "This file is over 700 KB, which the page cannot import. Import it on the command line with agentbox template import."],
};
