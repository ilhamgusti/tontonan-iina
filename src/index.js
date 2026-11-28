// Player-scoped entry point: mounts Chica (Tontonan) inside IINA's sidebar.
const { sidebar, console: log } = iina;
const { createChica } = require("./chica.js");

const chica = createChica(iina, true);
sidebar.loadFile("ui/index.html");
chica.attachView(sidebar);
log.log("Chica (Tontonan) sidebar loaded");
