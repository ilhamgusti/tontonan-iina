// Global entry point: adds Plugins -> Chica (Tontonan) menu item to browse & launch playback anytime.
const { menu, standaloneWindow, console: log } = iina;
const { createChica } = require("./chica");

const chica = createChica(iina, false);
let windowLoaded = false;

function openCatalog() {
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
