// El asistente de carga a veces dice «voy a cargar las seis» y no llama a ninguna herramienta: el dueño cree que
// quedó y no hay nada. Funciones puras (Deno y Node).
const sinTildes = (t) => String(t ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

const PROMESA = /\b(voy a|vamos a|procedo a|enseguida|en seguida)\s+(cargar|guardar|crear|anotar|subir|registrar|agregar)|\b(cargo|guardo|anoto|registro) (las|los|la|el|ahora|tus|esas|esos)\b|\bcreo (la|una) columna\b|\b(estoy) (cargando|guardando|creando|anotando)\b/;

/** ¿El mensaje anuncia que va a hacer algo (cargar, guardar, crear)? */
export const prometeSinHacer = (texto) => PROMESA.test(sinTildes(texto));

export const AVISO_HAZLO = "[Aviso del sistema] No llamaste ninguna herramienta, así que no se cargó ni se guardó nada. " +
  "Si ya tienes los datos, llama ahora a las herramientas. Si falta un dato, pregunta solo ese, sin decir que ya lo hiciste ni que lo vas a hacer.";

export const TEXTO_NO_HECHO = "Todavía no cargué ni guardé nada. Escríbeme «carga las fotos» para intentarlo otra vez; " +
  "si ya no ves tus fotos adjuntas, súbelas de nuevo.";
