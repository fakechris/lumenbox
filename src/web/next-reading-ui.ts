/** Limit prose, not the whole message: tables, diagrams and code can use the full thread. */
export const NEXT_READING_CSS = `
.thread > .msg, .thread > .msg-me { font-size: 1rem; line-height: 1.7; text-autospace: normal; }
.msg, .msg-me { max-width: 100%; overflow-wrap: anywhere; align-self: flex-start; }
.msg { padding: 5px 0; }
.msg > :is(p,ol,ul,blockquote) { max-inline-size: var(--reading-measure); }
.msg :is(p,li) { text-wrap: pretty; }
.msg > .msg-time { text-align: left; }
.msg :is(h1,h2,h3,h4,h5,h6) { text-wrap: balance; line-height: 1.35; margin: 1.4em 0 .35em; font-weight: 600; }
.msg > :is(h1,h2,h3,h4,h5,h6) { max-inline-size: 40rem; }
.msg :is(h1,h2,h3,h4,h5,h6):first-child { margin-top: 0; }
.msg h1 { font-size: 1.35em; } .msg h2 { font-size: 1.2em; } .msg h3 { font-size: 1.08em; }
.msg :is(h4,h5,h6) { font-size: 1em; }
.msg :is(ol,ul) { padding-inline-start: 1.55em; margin-block: .75em; }
.msg :is(h1,h2,h3,h4,h5,h6) + :is(ol,ul) { margin-block-start: 0; }
.msg li + li { margin-top: .4em; }
.msg :not(pre) > code {
  display: inline-block; max-width: 100%; font-size: .9em; line-height: 1.45;
  background: var(--rail); padding: .12em .32em; border-radius: 4px;
}
.msg p { margin: 0 0 .75em; } .msg p:last-child { margin-bottom: 0; }
.msg pre { background: var(--rail); padding: 14px 16px; border-radius: 8px; overflow: auto; font-size: .875rem; line-height: 1.55; }
.msg code { font-family: "IBM Plex Mono", ui-monospace, monospace; font-size: inherit; text-autospace: no-autospace; }
.msg table { font-variant-numeric: tabular-nums; display: block; max-width: 100%; overflow-x: auto; border-collapse: collapse; font-size: 14px; }
.msg td, .msg th { border-bottom: 1px solid var(--border); padding: 7px 12px; vertical-align: top; }
.msg th { background: var(--rail); text-align: start; font-weight: 600; }
`;
