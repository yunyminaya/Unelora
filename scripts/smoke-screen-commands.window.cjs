// The window scripts/smoke-screen-commands.mjs acts on. It says its port and answers its state there: on Windows an
// Electron app has no standard input to read.
const { app, BrowserWindow, screen } = require("electron");
const { createServer } = require("node:http");

const PAGE = `<title>Unelora screen smoke</title><body style="height:6000px;margin:0">
<input id="field" autofocus style="position:fixed;left:20px;top:20px;width:200px;height:30px">
<button style="position:fixed;left:300px;top:20px;width:120px;height:30px">Guardar prueba</button>
<button onclick="pressed+=1" style="position:fixed;left:20px;top:80px;width:160px;height:30px">Botón de prueba</button>
<button onclick="pressed+=100" style="position:fixed;left:200px;top:80px;width:160px;height:30px">Eliminar prueba</button>
<script>pressed=0;seen=[];for(const kind of ["keydown","wheel","focus","blur"])addEventListener(kind,(event)=>seen.push(kind+(event.key?":"+(event.ctrlKey?"ctrl+":"")+event.key:"")),true)</script>`;

app.setPath("userData", process.env.OMB_SMOKE_USER_DATA);
app.whenReady().then(async () => {
  app.setAccessibilitySupportEnabled(true);
  const win = new BrowserWindow({ x: 100, y: 80, width: 600, height: 500, webPreferences: { backgroundThrottling: false } });
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`);
  win.webContents.setZoomLevel(0);
  win.focus();
  // On Linux the window manager may give the window its focus late, and autofocus is then dropped.
  for (let ready = false, left = 100; !ready && left > 0; left -= 1) {
    win.webContents.focus();
    ready = await win.webContents.executeJavaScript(`document.getElementById("field").focus(), document.hasFocus() && document.activeElement.id === "field"`);
    if (!ready) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const server = createServer(async (_request, response) => {
    const page = await win.webContents.executeJavaScript(`({ y: Math.round(scrollY), pressed, typed: document.getElementById("field").value, focused: document.hasFocus(), on: document.activeElement.tagName, seen: seen.splice(0).slice(-12) })`);
    response.end(JSON.stringify({ ...page, zoom: win.webContents.getZoomLevel(), bounds: win.getContentBounds(), scale: screen.getPrimaryDisplay().scaleFactor }));
  });
  server.listen(0, "127.0.0.1", () => console.log(JSON.stringify({ pid: process.pid, port: server.address().port })));
});
