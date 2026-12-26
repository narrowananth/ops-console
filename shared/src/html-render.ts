import { z } from 'zod';

/**
 * HTML renders: a page the agent publishes with `html_render`, shown in a sandboxed frame above its reply
 * (docs/specs/html-renders-and-mcp-apps.md). The page protocol and the bootstrap script follow T3 Code's
 * `packages/shared/src/htmlRender` (MIT, see NOTICE).
 */

export const HTML_RENDER_TOOL = 'html_render';
export const HTML_PREVIEW_TOOL = 'html_preview';
export const HTML_RENDER_MIN_HEIGHT = 80;
export const HTML_RENDER_MAX_HEIGHT = 2000;
/** A frame fits the live page up to this height; only a page that grows with its frame reaches it. */
export const HTML_RENDER_MAX_FIT_HEIGHT = 20_000;
export const HTML_RENDER_MAX_TITLE_LENGTH = 200;
/** The widths the daemon measures a published page at, so a frame opens at the right height before the page loads. */
export const HTML_RENDER_MEASURE_WIDTHS = [320, 375, 430, 520, 640, 728, 860, 1000, 1144] as const;
/** The reply column's width on a desktop window. */
export const HTML_RENDER_COLUMN_WIDTH = 728;
export const HTML_RENDER_MAX_PAGE_BYTES = 25 * 1024 * 1024;
export const HTML_RENDER_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const HTML_RENDER_MAX_HTML_CHARS = 512_000;

/** A published page, as `GET /sessions/:id/html-renders/:call_id` answers. */
export const htmlRenderSchema = z.object({
  /** The `html_render` call that published it. */
  call_id: z.string(),
  title: z.string(),
  /** The height the agent gave, clamped. */
  height: z.number(),
  /** `[width, height]` pairs the daemon measured, sorted by width; empty when it could not measure. */
  heights: z.array(z.tuple([z.number(), z.number()])),
  created_at: z.string(),
});
export type HtmlRender = z.infer<typeof htmlRenderSchema>;

export const clampHtmlRenderHeight = (height: number): number =>
  Math.min(HTML_RENDER_MAX_HEIGHT, Math.max(HTML_RENDER_MIN_HEIGHT, Math.round(height)));

/** The page the daemon serves for the frame of an HTML render or an MCP App, under a policy of its own. */
export const AGENT_PAGE_PATH = '/agent-page.html';
/** What that page tells the console once it can take the HTML. */
export const AGENT_PAGE_READY = 'oc-agent-page';

/**
 * The one script an HTML page runs in the Viewer. A pinch inside the frame goes to the frame's page and never to the
 * console, so this forwards it as numbers, and the console zooms. `'*'` because an opaque frame cannot name the
 * console's origin; the message holds two numbers. The policy of the console page admits it by its hash, since the frame
 * is held to that policy too.
 */
export const HTML_VIEWER_FORWARDER = `(function () {
  var send = function (message) { parent.postMessage(message, '*'); };
  addEventListener('wheel', function (event) {
    if (!event.ctrlKey) return;
    event.preventDefault();
    send({ type: 'oc-zoom', kind: 'wheel', deltaY: event.deltaY, deltaMode: event.deltaMode });
  }, { passive: false });
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(function (kind) {
    addEventListener(kind, function (event) {
      event.preventDefault();
      send({ type: 'oc-zoom', kind: kind, scale: event.scale });
    }, { passive: false });
  });
})();`;

const fitHtmlRenderHeight = (contentHeight: number): number =>
  Math.min(HTML_RENDER_MAX_FIT_HEIGHT, Math.max(HTML_RENDER_MIN_HEIGHT, Math.ceil(contentHeight)));

/** The taller neighbouring measurement: a breakpoint between them can pick either height. */
function measuredHeight(heights: readonly (readonly [number, number])[], width: number): number {
  const above = heights.findIndex(([measured]) => measured >= width);
  if (above === -1) return heights.at(-1)?.[1] ?? HTML_RENDER_MIN_HEIGHT;
  const low = heights[above]?.[0] === width ? above : Math.max(0, above - 1);
  return Math.max(heights[low]?.[1] ?? 0, heights[above]?.[1] ?? 0);
}

/**
 * The frame's height at `width`. A page even a few pixels taller than its frame scrolls inside it, so the frame fits the
 * page: the live page's own report wins (`contentHeight`), then the daemon's measurement, then the agent's height.
 */
export function htmlRenderFrameHeight(
  render: Pick<HtmlRender, 'height' | 'heights'>,
  width: number,
  contentHeight?: number,
): number {
  if (contentHeight !== undefined) return fitHtmlRenderHeight(contentHeight);
  if (render.heights.length === 0) return clampHtmlRenderHeight(render.height);
  const cap =
    measuredHeight(render.heights, HTML_RENDER_COLUMN_WIDTH) > render.height ? render.height : HTML_RENDER_MAX_HEIGHT;
  return clampHtmlRenderHeight(Math.min(cap, measuredHeight(render.heights, width)));
}

/**
 * A page that sizes itself from its frame can chase the frame forever. Once its reported heights change direction four
 * times within a second, the frame holds the taller of the last two for the rest of the page's life.
 */
export function htmlRenderHeightFollower(): (reported: number, now: number) => number {
  let previous: number | undefined;
  let direction = 0;
  let flips: number[] = [];
  let held: number | undefined;
  return (reported, now) => {
    if (held !== undefined) return held;
    const height = fitHtmlRenderHeight(reported);
    const next = previous === undefined ? 0 : Math.sign(height - previous);
    if (next !== 0 && next === -direction) {
      flips = [...flips.filter((at) => now - at < 1000), now];
      if (flips.length >= 4) held = Math.max(height, previous ?? height);
    }
    if (next !== 0) direction = next;
    previous = height;
    return held ?? height;
  };
}

/** The file name a saved page gets: the title, without characters a file system refuses. */
export function htmlRenderFileName(title: string): string {
  const name = title
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
    .trim();
  return `${name || 'Page'}.html`;
}

export const HTML_RENDER_THEME_GUIDE = [
  'Use theme CSS variables on :root, not fixed colors:',
  '--background, --foreground, --muted, --card, --popover, --secondary, --border, --ring, --primary, --accent, --destructive, --warning, --success, --info, --code-background',
  '(most have a matching -foreground; accent, destructive, and warning also have -surface),',
  '--chart-1 to --chart-6, --radius, --font-sans, --font-mono.',
  'The base sheet sets background, text, and font.',
].join(' ');

export const HTML_RENDER_LAYOUT_GUIDE = [
  `Frame width is reply width (${HTML_RENDER_COLUMN_WIDTH}px on a desktop window, about 360px on a phone), on the Session background.`,
  'Leave html, body, and the outer element with no background color, no outer card, border, banner title, or side padding. This wins over any rule that sets a page background.',
  'The console adds an overridable 8px html gutter for selection rings and shadows. Use fluid widths; wrap wide tables in overflow-x:auto divs.',
  'A box that needs its own background gets 16px padding and var(--radius) corners. Give charts fixed pixel heights.',
  'Let content set height; vh or height:100% on html/body is rejected or loops.',
  'Public https CDNs load; local and private network addresses are blocked.',
].join(' ');

/** The theme a frame's page reads: light or dark, and the CSS variables the guide names. */
export type HtmlRenderTheme = { appearance: 'light' | 'dark'; variables: Record<string, string> };

/** Ops Console's two palettes in the variables the guide names, for the default sheet a page starts with. */
const PALETTES: Record<'light' | 'dark', Record<string, string>> = {
  light: {
    '--background': '#f3f2f2',
    '--foreground': '#201e1d',
    '--muted': '#ebe9e8',
    '--muted-foreground': '#605d5d',
    '--card': '#fbfafa',
    '--card-foreground': '#201e1d',
    '--popover': '#fbfafa',
    '--popover-foreground': '#201e1d',
    '--secondary': '#eae7e7',
    '--secondary-foreground': '#201e1d',
    '--border': '#d7d3d3',
    '--input': '#d7d3d3',
    '--ring': '#ec3013',
    '--primary': '#ec3013',
    '--primary-foreground': '#ffffff',
    '--accent': '#dd2b0f',
    '--accent-foreground': '#ffffff',
    '--accent-surface': '#fff2ef',
    '--accent-surface-foreground': '#7c1405',
    '--destructive': '#ae1800',
    '--destructive-foreground': '#ae1800',
    '--destructive-surface': '#fdeceb',
    '--warning': '#b26b00',
    '--warning-foreground': '#b26b00',
    '--warning-surface': '#fdf1dc',
    '--success': '#2f7d3b',
    '--success-foreground': '#1d6b30',
    '--info': '#2a5db0',
    '--info-foreground': '#2a5db0',
    '--code-background': '#2d2b2b',
    '--code-foreground': '#f8f4f4',
    '--chart-1': '#dd2b0f',
    '--chart-2': '#0d9488',
    '--chart-3': '#d97706',
    '--chart-4': '#9333ea',
    '--chart-5': '#2a5db0',
    '--chart-6': '#65a30d',
  },
  dark: {
    '--background': '#1d1a18',
    '--foreground': '#e9e5e4',
    '--muted': '#221e1d',
    '--muted-foreground': '#b7b3b1',
    '--card': '#272322',
    '--card-foreground': '#e9e5e4',
    '--popover': '#2e2a29',
    '--popover-foreground': '#e9e5e4',
    '--secondary': '#373331',
    '--secondary-foreground': '#e9e5e4',
    '--border': '#44403e',
    '--input': '#44403e',
    '--ring': '#ea7a5e',
    '--primary': '#ea7a5e',
    '--primary-foreground': '#1a1413',
    '--accent': '#ea7a5e',
    '--accent-foreground': '#1a1413',
    '--accent-surface': '#3d2722',
    '--accent-surface-foreground': '#f8beaf',
    '--destructive': '#f29f8a',
    '--destructive-foreground': '#f4b0aa',
    '--destructive-surface': '#3a2321',
    '--warning': '#e9b364',
    '--warning-foreground': '#e9b364',
    '--warning-surface': '#3a2e1c',
    '--success': '#7cc58c',
    '--success-foreground': '#95d7a2',
    '--info': '#7faee9',
    '--info-foreground': '#9dc1ee',
    '--code-background': '#171413',
    '--code-foreground': '#dad7d5',
    '--chart-1': '#ea7a5e',
    '--chart-2': '#2dd4bf',
    '--chart-3': '#fbbf24',
    '--chart-4': '#c084fc',
    '--chart-5': '#7faee9',
    '--chart-6': '#a3e635',
  },
};

export const HTML_RENDER_FONTS = {
  sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif',
  mono: '"SF Mono", "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace',
};

/** The default theme of `appearance`, with the console's radius and fonts. */
export function defaultHtmlRenderTheme(appearance: 'light' | 'dark'): HtmlRenderTheme {
  return {
    appearance,
    variables: {
      ...PALETTES[appearance],
      '--radius': '0.625rem',
      '--font-sans': HTML_RENDER_FONTS.sans,
      '--font-mono': HTML_RENDER_FONTS.mono,
    },
  };
}

// The bridge between a page and the console: JSON-RPC 2.0 over postMessage, MCP Apps' method names where one exists.
export const HOST_CONTEXT_CHANGED_METHOD = 'ui/notifications/host-context-changed';
export const OPEN_LINK_METHOD = 'ui/open-link';
export const SIZE_CHANGED_METHOD = 'ui/notifications/size-changed';
/** The shortcuts the page forwards, because a focused frame keeps the keys it gets. */
export const SHORTCUTS_METHOD = 'oc/notifications/shortcuts';
export const KEY_DOWN_METHOD = 'oc/notifications/keydown';
export const OPEN_IMAGE_METHOD = 'oc/notifications/open-image';
export const THEME_FRAGMENT_KEY = 'oc-theme';
export const CONTAIN_SCROLL_FRAGMENT_KEY = 'oc-contain-scroll';

const rpc = z.object({ jsonrpc: z.literal('2.0') });

/** The height the page reported, or undefined for any other message. */
export function readHtmlRenderContentHeight(data: unknown): number | undefined {
  const parsed = rpc
    .extend({ method: z.literal(SIZE_CHANGED_METHOD), params: z.object({ height: z.number().positive() }) })
    .safeParse(data);
  return parsed.success && Number.isFinite(parsed.data.params.height) ? parsed.data.params.height : undefined;
}

/** A link the page asks to open: http or https only. */
export function readHtmlRenderLinkRequest(
  data: unknown,
): { id: string | number; url: string; metaKey: boolean; ctrlKey: boolean } | undefined {
  const parsed = rpc
    .extend({
      id: z.union([z.string(), z.number()]),
      method: z.literal(OPEN_LINK_METHOD),
      params: z.object({ url: z.string(), metaKey: z.boolean().optional(), ctrlKey: z.boolean().optional() }),
    })
    .safeParse(data);
  if (!parsed.success || !/^https?:\/\//i.test(parsed.data.params.url)) return undefined;
  const { id, params } = parsed.data;
  return { id, url: params.url, metaKey: params.metaKey === true, ctrlKey: params.ctrlKey === true };
}

export type HtmlRenderImage = { src: string; name: string };

/** Images a page may hand the console's viewer: https URLs, and `data:` images (published local images are). */
function isImageSource(src: string): boolean {
  if (/^https:\/\//i.test(src)) return true;
  const type = /^data:([^;,]*)[;,]/i.exec(src)?.[1]?.trim().toLowerCase();
  return type !== undefined && (type === '' || type.startsWith('image/') || type === 'application/octet-stream');
}

function readImage(value: unknown): HtmlRenderImage | undefined {
  const parsed = z.object({ src: z.string(), name: z.string().optional() }).safeParse(value);
  if (!parsed.success || !isImageSource(parsed.data.src)) return undefined;
  const label = Array.from(parsed.data.name?.trim() ?? '')
    .slice(0, HTML_RENDER_MAX_TITLE_LENGTH)
    .join('');
  return { src: parsed.data.src, name: label || 'Image' };
}

/** The image the reader clicked and the page's other images, to step through in the viewer. */
export function readHtmlRenderImageRequest(data: unknown): { images: HtmlRenderImage[]; index: number } | undefined {
  const parsed = rpc
    .extend({
      method: z.literal(OPEN_IMAGE_METHOD),
      params: z.object({
        src: z.unknown(),
        name: z.unknown(),
        images: z.array(z.unknown()).optional(),
        index: z.number().optional(),
      }),
    })
    .safeParse(data);
  if (!parsed.success) return undefined;
  const clicked = readImage(parsed.data.params);
  if (clicked === undefined) return undefined;
  const gallery: HtmlRenderImage[] = [];
  let at = -1;
  (parsed.data.params.images ?? []).forEach((entry, position) => {
    const image = readImage(entry);
    if (image === undefined) return;
    if (position === parsed.data.params.index) at = gallery.length;
    gallery.push(image);
  });
  return at >= 0 && gallery[at]?.src === clicked.src ? { images: gallery, index: at } : { images: [clicked], index: 0 };
}

export type HtmlRenderKey = {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  repeat: boolean;
};

/** A key the page forwarded: Escape, or one of the shortcuts the console told it. */
export function readHtmlRenderKeyDown(data: unknown): HtmlRenderKey | undefined {
  const parsed = rpc
    .extend({
      method: z.literal(KEY_DOWN_METHOD),
      params: z.object({
        key: z.string(),
        code: z.string(),
        metaKey: z.boolean().optional(),
        ctrlKey: z.boolean().optional(),
        shiftKey: z.boolean().optional(),
        altKey: z.boolean().optional(),
        repeat: z.boolean().optional(),
      }),
    })
    .safeParse(data);
  if (!parsed.success) return undefined;
  const { params } = parsed.data;
  return {
    key: params.key,
    code: params.code,
    metaKey: params.metaKey === true,
    ctrlKey: params.ctrlKey === true,
    shiftKey: params.shiftKey === true,
    altKey: params.altKey === true,
    repeat: params.repeat === true,
  };
}

export type HtmlRenderShortcut = {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
};

export const htmlRenderShortcutsMessage = (shortcuts: HtmlRenderShortcut[], blocked: HtmlRenderShortcut[]) =>
  ({ jsonrpc: '2.0', method: SHORTCUTS_METHOD, params: { shortcuts, blocked } }) as const;

export const htmlRenderResult = (id: string | number) => ({ jsonrpc: '2.0', id, result: {} }) as const;

export const htmlRenderThemeMessage = (theme: HtmlRenderTheme) =>
  ({
    jsonrpc: '2.0',
    method: HOST_CONTEXT_CHANGED_METHOD,
    params: { theme: theme.appearance, styles: { variables: theme.variables } },
  }) as const;

export const htmlRenderThemeFragment = (theme: HtmlRenderTheme): string =>
  `#${THEME_FRAGMENT_KEY}=${encodeURIComponent(JSON.stringify(theme))}`;

const BASE_CSS = `html{box-sizing:border-box;padding:8px;background:var(--background);color:var(--foreground);font-family:var(--font-sans);font-size:14px;line-height:1.5;-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%;scrollbar-width:none}html::-webkit-scrollbar{display:none}body{margin:0}code,kbd,pre,samp{font-family:var(--font-mono)}:where(:focus-visible){outline:2px solid var(--ring)}:focus-visible{outline-width:2px!important;outline-offset:-2px!important}:where(img:not(a[href] img,button img)){cursor:zoom-in}`;

/**
 * The page's first script: theme, height, links, images, shortcuts and Escape for the console, and a `scrollIntoView`
 * that stays inside the frame. Plain ES2017 so every engine the console runs in reads it.
 */
export const HTML_RENDER_BOOTSTRAP = `(function(){
var THEME=${JSON.stringify(THEME_FRAGMENT_KEY)},CONTAIN=${JSON.stringify(CONTAIN_SCROLL_FRAGMENT_KEY)};
var sheet=document.getElementById("oc-theme");if(!sheet)return;
var inFrame=window.parent!==window;
function post(m){window.parent.postMessage(m,"*");}
function applyTheme(t){if(!t||!t.variables||typeof t.variables!=="object")return;var css=":root{color-scheme:"+(t.appearance==="light"?"light":"dark")+";";for(var k in t.variables){if(/^--[a-z0-9-]+$/.test(k))css+=k+":"+String(t.variables[k]).replace(/[;{}<>]/g,"")+";";}sheet.textContent=css+"}";}
var m=new RegExp("[#&]"+THEME+"=([^&]*)").exec(location.hash);
if(m){try{applyTheme(JSON.parse(decodeURIComponent(m[1])));}catch(e){}}
var contain=new RegExp("[#&]"+CONTAIN+"(?:&|$)").test(location.hash);
window.addEventListener("message",function(e){var d=e.data;if(e.source!==window.parent||!d||d.jsonrpc!=="2.0")return;if(d.method===${JSON.stringify(HOST_CONTEXT_CHANGED_METHOD)}&&d.params&&d.params.styles)applyTheme({appearance:d.params.theme,variables:d.params.styles.variables});if(d.method===${JSON.stringify(SHORTCUTS_METHOD)}&&d.params&&Array.isArray(d.params.shortcuts)&&Array.isArray(d.params.blocked)){shortcuts=d.params.shortcuts;blocked=d.params.blocked;}});
var linkId=0;
document.addEventListener("click",function(e){if(!e.isTrusted||e.defaultPrevented)return;var path=e.composedPath();var link=null;for(var i=0;i<path.length;i++){if(path[i].matches&&path[i].matches("a[href]")){link=path[i];break;}}if(!link)return;var url;try{url=new URL(link.getAttribute("href"),document.baseURI);}catch(x){return;}if(!/^https?:$/.test(url.protocol)||url.href.split("#")[0]===location.href.split("#")[0])return;if(!inFrame){link.setAttribute("target","_blank");link.setAttribute("rel","noopener");return;}e.preventDefault();post({jsonrpc:"2.0",id:"oc-link-"+(++linkId),method:${JSON.stringify(OPEN_LINK_METHOD)},params:{url:url.href,metaKey:e.metaKey,ctrlKey:e.ctrlKey}});},true);
document.addEventListener("click",function(e){var c=e.composedPath()[0];c=c&&c.closest?c.closest("label,a[href],button,input,select,textarea"):null;if(e.isTrusted&&c&&c.tagName==="LABEL"&&c.control&&document.activeElement!==c.control)c.control.focus({preventScroll:true});},true);
if(!inFrame)return;
if(contain){Element.prototype.scrollIntoView=function(v){var o=v!==null&&typeof v==="object"?v:{block:v==null||v?"start":"end"};var px=function(s){return parseFloat(s)||0;};var st=getComputedStyle(this);if(st.position==="fixed")return;var b=this.getBoundingClientRect();var top=b.top-px(st.scrollMarginTop),bottom=b.bottom+px(st.scrollMarginBottom),left=b.left-px(st.scrollMarginLeft),right=b.right+px(st.scrollMarginRight);var x=0,y=0;function delta(s,en,lo,hi,a){if(a==="start")return s-lo;if(a==="end")return en-hi;if(a==="center")return(s+en-lo-hi)/2;if(s<lo&&en>hi)return 0;var big=en-s>hi-lo;if(s<lo)return big?en-hi:s-lo;if(en>hi)return big?s-lo:en-hi;return 0;}function scroll(c,css,ot,ol,sc){var dy=delta(top-y,bottom-y,ot+px(css.scrollPaddingTop),ot+c.clientHeight-px(css.scrollPaddingBottom),o.block||"start");var dx=delta(left-x,right-x,ol+px(css.scrollPaddingLeft),ol+c.clientWidth-px(css.scrollPaddingRight),o.inline||"nearest");var ddy=Math.max(-c.scrollTop,Math.min(c.scrollHeight-c.clientHeight-c.scrollTop,dy));var ddx=Math.max(-c.scrollLeft,Math.min(c.scrollWidth-c.clientWidth-c.scrollLeft,dx));if(ddx||ddy)sc.scrollBy({left:ddx,top:ddy,behavior:o.behavior||"auto"});x+=ddx;y+=ddy;}var vp=document.scrollingElement||document.documentElement;var n=this;while((n=n.parentElement||(n.getRootNode()&&n.getRootNode().host))){if(n===vp||n===document.documentElement)continue;var css=getComputedStyle(n);if(/auto|scroll|hidden/.test(css.overflowX+css.overflowY)){var r=n.getBoundingClientRect();scroll(n,css,r.top+n.clientTop,r.left+n.clientLeft,n);}if(css.position==="fixed")return;}scroll(vp,getComputedStyle(vp),0,0,window);};}
var last;function measure(){var r=document.documentElement;var h=Math.ceil(r.scrollHeight>r.clientHeight?r.scrollHeight:r.getBoundingClientRect().height);if(h===last)return;last=h;post({jsonrpc:"2.0",method:${JSON.stringify(SIZE_CHANGED_METHOD)},params:{height:h}});}
var ro=window.ResizeObserver&&new ResizeObserver(measure);if(ro)ro.observe(document.documentElement);
document.addEventListener("DOMContentLoaded",function(){if(document.body&&ro)ro.observe(document.body);measure();});window.addEventListener("load",measure);
function describe(i){return{src:i.currentSrc||i.src,name:i.alt||i.title||""};}
window.addEventListener("click",function(e){if(!e.isTrusted||e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;var t=e.composedPath()[0];if(!(t instanceof Element)||t.tagName!=="IMG"||t.closest("a[href],button"))return;var clicked=describe(t);if(!clicked.src)return;var before=t.getBoundingClientRect();var open=function(b){if(b!==e)return;window.removeEventListener("click",open);if(e.defaultPrevented)return;var after=t.getBoundingClientRect();if(before.width!==after.width||before.height!==after.height)return;var images=[],index=-1;for(var k=0;k<document.images.length;k++){var it=document.images[k];if(it.closest("a[href],button"))continue;var en=describe(it);if(!en.src)continue;if(it===t)index=images.length;images.push(en);}post({jsonrpc:"2.0",method:${JSON.stringify(OPEN_IMAGE_METHOD)},params:{src:clicked.src,name:clicked.name,images:images,index:index}});};window.addEventListener("click",open);setTimeout(function(){window.removeEventListener("click",open);});},true);
var shortcuts=[],blocked=[];
var CODES={Backquote:"\`",Backslash:"\\\\",BracketLeft:"[",BracketRight:"]",Comma:",",Equal:"=",Minus:"-",Period:".",Quote:"'",Semicolon:";",Slash:"/"};
function keys(e){var k=e.key.toLowerCase();if(/^[a-z]$/.test(k))return[k];var c=e.code||"";var out=[k];if(e.shiftKey&&!e.altKey&&(e.key==="{"||e.key==="}"))out.push(e.key==="{"?"[":"]");if((e.key.length===1||e.key==="Dead")&&/^Key[A-Z]$/.test(c))out.push(c.slice(3).toLowerCase());if(/^Digit\\d$/.test(c))out.push(c.slice(5));if(CODES[c])out.push(CODES[c]);return out;}
window.addEventListener("keydown",function(e){var t=e.composedPath()[0];if(!e.isTrusted||e.isComposing)return;if(e.key==="Escape"){if(e.repeat||document.fullscreenElement||document.querySelector(":modal"))return;var fwd=function(b){if(b!==e||e.defaultPrevented||e.cancelBubble)return;post({jsonrpc:"2.0",method:${JSON.stringify(KEY_DOWN_METHOD)},params:{key:e.key,code:e.code}});};window.addEventListener("keydown",fwd);setTimeout(function(){window.removeEventListener("keydown",fwd);});return;}
if((e.getModifierState&&e.getModifierState("AltGraph")&&!/^[a-z0-9]$/i.test(e.key))||(t&&t.isContentEditable)||(t&&/^(?:INPUT|TEXTAREA|SELECT)$/.test(t.tagName)))return;var ks=keys(e);var match=function(s){return s&&s.metaKey===e.metaKey&&s.ctrlKey===e.ctrlKey&&s.shiftKey===e.shiftKey&&s.altKey===e.altKey&&ks.indexOf(s.key)>=0;};if(!shortcuts.some(match)||blocked.some(match))return;var f=function(b){window.removeEventListener("keydown",f);if(b!==e||e.defaultPrevented)return;e.preventDefault();post({jsonrpc:"2.0",method:${JSON.stringify(KEY_DOWN_METHOD)},params:{key:e.key,code:e.code||"",metaKey:e.metaKey,ctrlKey:e.ctrlKey,shiftKey:e.shiftKey,altKey:e.altKey,repeat:e.repeat}});};window.addEventListener("keydown",f);setTimeout(function(){window.removeEventListener("keydown",f);});},true);
})();`;

function rootRule(theme: HtmlRenderTheme): string {
  const declarations = Object.entries(theme.variables)
    .map(([name, value]) => `${name}:${value};`)
    .join('');
  return `:root{color-scheme:${theme.appearance};${declarations}}`;
}

/**
 * Where a page may load from: inline code, `data:` and `blob:`, and public https. Plain http is out, so loopback,
 * private-network and `.local` servers and the console itself are unreachable; `form-action` and `base-uri` are closed.
 */
export const HTML_RENDER_CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' https: data: blob:",
  "style-src 'unsafe-inline' https: data:",
  'img-src https: data: blob:',
  'font-src https: data:',
  'media-src https: data: blob:',
  'connect-src https: wss: data: blob:',
  'frame-src https: data: blob:',
  'worker-src blob: data:',
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const blankNonMarkup = (html: string): string =>
  html.replace(
    /<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<(script|style|textarea|title|xmp|iframe|noembed|noframes|noscript|template)\b[\s\S]*?(?:<\/\1\s*>|$)|<plaintext\b[\s\S]*$/gi,
    (match) => ' '.repeat(match.length),
  );

/**
 * The page as the console keeps it: the policy, the default theme sheet, the base sheet and the bootstrap first in its
 * `<head>`, so they hold before any of the page's own code runs.
 */
export function injectHtmlRenderBootstrap(html: string): string {
  const scan = blankNonMarkup(html);
  const css = `${rootRule(defaultHtmlRenderTheme('dark'))}@media (prefers-color-scheme: light){${rootRule(defaultHtmlRenderTheme('light'))}}`;
  const markup = [
    `<meta http-equiv="Content-Security-Policy" content="${HTML_RENDER_CONTENT_SECURITY_POLICY}">`,
    /<meta\s[^<>]*charset/i.test(scan.slice(0, 4096)) ? '' : '<meta charset="utf-8">',
    /<meta\s[^<>]*name\s*=\s*["']?viewport/i.test(scan)
      ? ''
      : '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<style id="oc-theme">${css}</style>`,
    `<style>${BASE_CSS}</style>`,
    `<script>${HTML_RENDER_BOOTSTRAP}</script>`,
  ].join('');
  const head = /<head(?:\s(?:[^"'<>]|"[^"]*"|'[^']*')*)?>/i.exec(scan);
  if (head) return html.slice(0, head.index + head[0].length) + markup + html.slice(head.index + head[0].length);
  const root = /<html(?:\s(?:[^"'<>]|"[^"]*"|'[^']*')*)?>/i.exec(scan);
  if (root)
    return `${html.slice(0, root.index + root[0].length)}<head>${markup}</head>${html.slice(root.index + root[0].length)}`;
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  if (doctype) return `${doctype[0]}<head>${markup}</head>${html.slice(doctype[0].length)}`;
  return `<!doctype html><head>${markup}</head>${html}`;
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** The eight numbers of an IPv6 address: an IPv4 ending makes two of them, and a zone (`fe80::1%en0`) is dropped. */
function ipv6Groups(address: string): number[] {
  const [left = [], right = []] = address
    .replace(/%.*$/, '')
    .replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_all, a, b, c, d) =>
      [Number(a) * 256 + Number(b), Number(c) * 256 + Number(d)].map((group) => group.toString(16)).join(':'),
    )
    .split('::')
    .map((part) => (part === '' ? [] : part.split(':')));
  const zeros = Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0');
  return [...left, ...zeros, ...right].map((group) => Number.parseInt(group, 16));
}

/**
 * A host a page may not reach: loopback, a private or link-local network, `.local`, `.localhost` and `.internal` names,
 * and IPv6 local ranges. Used where the console can see an address before a request: the preview's Chrome and the page
 * text at publish.
 */
export function isPrivateHost(host: string): boolean {
  const name = host
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
  if (name === 'localhost' || /\.(localhost|local|internal|lan|home\.arpa)$/.test(name)) return true;
  const v4 = IPV4.exec(name);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  if (name.includes(':')) {
    const groups = ipv6Groups(name);
    const [first = 0, , , , , , high = 0, low = 0] = groups;
    // `::ffff:a.b.c.d`, `::a.b.c.d` and `64:ff9b::a.b.c.d` lead to the IPv4 address; `::` and `::1` read as 0.0.0.x.
    if (/^(0,0,0,0,0,(0|65535)|100,65435,0,0,0,0)$/.test(groups.slice(0, 6).join())) {
      return isPrivateHost([high >> 8, high & 255, low >> 8, low & 255].join('.'));
    }
    // fc00::/7, then link-local fe80::/10 and the older site-local fec0::/10.
    return (first & 0xfe00) === 0xfc00 || (first & 0xff80) === 0xfe80;
  }
  return false;
}

/** The local and private addresses a page names in its text, as `scheme://host`, each once. */
export function privateAddressesIn(html: string): string[] {
  const found = new Set<string>();
  for (const match of html.matchAll(/\b(?:https?|wss?|ftp):\/\/(\[[0-9a-f:.]+\]|[^\s/"'`<>?#:\\)]+)/gi)) {
    const host = match[1] ?? '';
    if (isPrivateHost(host)) found.add(match[0]);
  }
  return [...found];
}
