// The window scripts/smoke-screen-commands.mjs acts on. Each line on stdin asks for its state.
const { app, BrowserWindow } = require("electron");
const { createInterface } = require("node:readline");

const PAGE = `<title>Unelora screen smoke</title><body style="height:6000px;margin:0">
<input id="field" autofocus style="position:fixed;left:20px;top:20px;width:200px;height:30px">
<button style="position:fixed;left:300px;top:20px;width:120px;height:30px">Guardar prueba</button>`;

app.setPath("userData", process.env.OMB_SMOKE_USER_DATA);
app.whenReady().then(async () => {
  app.setAccessibilitySupportEnabled(true);
  const win = new BrowserWindow({ x: 100, y: 80, width: 600, height: 500, webPreferences: { backgroundThrottling: false } });
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`);
  win.webContents.setZoomLevel(0);
  win.focus();
  createInterface({ input: process.stdin }).on("line", async () => {
    const page = await win.webContents.executeJavaScript(`({ y: Math.round(scrollY), typed: document.getElementById("field").value })`);
    console.log(JSON.stringify({ ...page, zoom: win.webContents.getZoomLevel(), bounds: win.getContentBounds(), scale: require("electron").screen.getPrimaryDisplay().scaleFactor }));
  }).on("close", () => app.quit());
  console.log(JSON.stringify({ pid: process.pid }));
});
