// Global entry point: adds Plugins -> Buka Chica (Tontonan) menu item to browse & launch playback anytime.
const { menu, standaloneWindow, console: log } = iina;
const { createChica } = require("./chica.js");

let chica = null;
let windowLoaded = false;

function openCatalog() {
  if (!chica) chica = createChica(iina, false);
  if (!windowLoaded) {
    standaloneWindow.loadFile("ui/index.html");
    standaloneWindow.setProperty({
      title: "Chica · Tontonan",
      resizable: true,
      miniaturizable: true,
    });
    standaloneWindow.setFrame(980, 680);
    chica.attachView(standaloneWindow);
    windowLoaded = true;
  }
  standaloneWindow.open();
}

menu.addItem(menu.item("Buka Chica (Tontonan)", openCatalog));
log.log("Chica (Tontonan) global entry registered");
