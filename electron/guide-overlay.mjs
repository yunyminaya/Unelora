const SHOWN_MS = 45_000;
const PAD = 6;
const overlays = new WeakSet();
export const isGuideOverlay = (win) => overlays.has(win);
const CARD = { width: 280, gap: 12, margin: 12 };

/** Where the ring and its words go on one display, in that display's own points. */
export function guideLayout(box, display) {
  const left = Math.max(0, box.x - display.x - PAD), top = Math.max(0, box.y - display.y - PAD);
  const right = Math.min(display.width, box.x - display.x + box.width + PAD), bottom = Math.min(display.height, box.y - display.y + box.height + PAD);
  const below = bottom + CARD.gap < display.height - 110;
  const x = Math.min(Math.max(CARD.margin, (left + right - CARD.width) / 2), display.width - CARD.width - CARD.margin);
  return { ring: { left, top, width: right - left, height: bottom - top }, card: { left: x, ...(below ? { top: bottom + CARD.gap } : { bottom: display.height - top + CARD.gap }) } };
}

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:transparent;font:600 14px/1.4 -apple-system,BlinkMacSystemFont,system-ui,sans-serif}
#ring{position:fixed;box-sizing:border-box;border:3px solid #1084fe;border-radius:12px;box-shadow:0 0 0 2px #ffffffd9,0 0 24px #1084fe80}
#card{position:fixed;box-sizing:border-box;width:${CARD.width}px;padding:10px 14px;border-radius:12px;background:#111111f5;color:#fcfcfc;border:1px solid #ffffff2e;overflow-wrap:anywhere}
#ring{animation:arrive 240ms ease-out}
@keyframes arrive{from{transform:scale(1.25);opacity:0}to{transform:none;opacity:1}}
@media (prefers-reduced-motion: reduce){#ring{animation:none}}
</style></head><body><div id="ring"></div><div id="card" role="status"></div><script>
function render({ring,card,text}){
  const place=(id,at)=>{const style=document.getElementById(id).style;for(const side of ["left","top","bottom","width","height"])style[side]=at[side]===undefined?"":at[side]+"px"};
  place("ring",ring);place("card",card);
  document.getElementById("card").textContent=text;
}
</script></body></html>`;

/** The ring that shows the person where to click. It never takes a click or the keyboard: the app under it does. */
export function createGuideOverlay({ BrowserWindow, screen, platform = process.platform }) {
  let win = null, timer = null;
  const clear = () => {
    clearTimeout(timer);
    const closing = win;
    win = null;
    if (closing && !closing.isDestroyed()) closing.destroy();
  };
  return {
    clear,
    async show({ box: found, text }) {
      clear();
      // Windows reports controls in physical pixels; Electron places windows in scaled ones.
      const box = platform === "win32" ? screen.screenToDipRect(null, Object.fromEntries(Object.entries(found).map(([side, at]) => [side, Math.round(at)]))) : found;
      const { bounds } = screen.getDisplayNearestPoint({ x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) });
      const target = new BrowserWindow({
        ...(platform === "darwin" ? { type: "panel" } : {}), ...bounds, frame: false, transparent: true, backgroundColor: "#00000000", focusable: false, skipTaskbar: true, hasShadow: false,
        resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, enableLargerThanScreen: true, show: false, hiddenInMissionControl: true,
        webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
      });
      win = target;
      overlays.add(target);
      target.setIgnoreMouseEvents(true);
      target.excludedFromShownWindowsMenu = true;
      target.setAlwaysOnTop(true, "screen-saver");
      // Electron/macOS: skipTransformProcessType keeps the Dock icon.
      target.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
      target.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      target.webContents.on("will-navigate", (event) => event.preventDefault());
      try {
        await target.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`);
        if (win !== target) return;
        target.setBounds(bounds);
        await target.webContents.executeJavaScript(`render(${JSON.stringify({ ...guideLayout(box, bounds), text })})`);
        if (win !== target) return;
        target.showInactive();
      } catch (error) {
        if (win === target) clear();
        throw error;
      }
      timer = setTimeout(clear, SHOWN_MS);
    },
  };
}
