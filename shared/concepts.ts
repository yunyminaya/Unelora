// What a word is about, across Spanish and English: "me deben", "cobrar" and "unpaid invoice" meet without sharing a
// letter. A fixed list, no model and no network, so the same words always find the same things on every computer.
// Each entry is the start of a word without accents; a trailing "=" asks for the whole word. Only words that say what
// a request is about belong here: a verb that fits any task (make, send, look) would join everything to everything.
const CONCEPTS: Readonly<Record<string, string>> = {
  collect: "cobr deuda deudor debe= deben= debia= debian= adeud moros factur impag invoic billing debt overdue unpaid owe= owes= owed= owing= receivabl",
  pay: "pago= pagos= pagar= pagan= pagad paguen= pague= paga= abono= abonos= payment pay= pays= paid= paying= unpaid",
  late: "atrasad vencid retras tarde= overdue late= delay",
  remind: "recordar= recordatori recuerd avis remind reminder nudge= followup",
  advert: "anunci comercial= comerciales= publicid promo promocion campan advert ads= ad= commercial= commercials= campaign",
  video: "video= videos= reel= reels= clip= clips= pelicul grabacion footage= film= films=",
  social: "redes= instagram tiktok facebook youtube twitter seguidor followers= social=",
  picture: "foto fotograf imagen imagenes retrat dibuj image picture photo drawing",
  appointment: "cita= citas= reunion junta= juntas= turno= turnos= calendari appointment meeting calendar",
  health: "medic doctor dentist clinic hospital salud enferm receta= recetas= farmaci health clinic pharmac prescri",
  travel: "viaj vuelo= vuelos= hotel pasaje= pasajes= aeropuert boleto avion travel trip= trips= flight airport ticket",
  car: "carro= carros= coche= coches= auto= autos= vehicul camion= troca= mecanic car= cars= vehicle truck= mechanic",
  home: "casa= casas= hogar vivienda apartament alquiler renta= rentas= hipotec inquilin house= houses= home= apartment rent= rental mortgage tenant landlord",
  food: "comida= comidas= cena= cenas= almuerz desayun recetas= restaurant cocin food meal dinner= lunch= breakfast recipe cook",
  grocery: "supermercad mercado= despensa= viveres= grocer supermarket pantry=",
  buy: "comprar= compra= compras= compre= adquir buy= buying= purchas",
  sell: "vender= vende= venda= venden= venta= ventas= vendedor sell= selling= sale= sales= seller",
  client: "client comprador prospect customer buyer lead= leads=",
  product: "producto= productos= articulo= articulos= mercanci product= products= merchandise",
  shipping: "envio= envios= paquete= paquetes= entrega= entregas= paqueteri shipping shipment parcel package= packages= delivery deliveries tracking=",
  returns: "devolucion devolver= reembols refund",
  stock: "inventari existencias= almacen bodega= inventory stock= warehouse",
  price: "precio= precios= costo= costos= coste= costes= cotiza presupuest tarifa= tarifas= price= prices= pricing= cost= costs= quote= quotes= budget estimate=",
  cheap: "barat descuent oferta= ofertas= rebaja= rebajas= cheap discount bargain deal= deals=",
  tax: "impuest fiscal= hacienda= tribut tax= taxes= irs=",
  money: "dinero= plata= ganancia= ganancias= ingreso= ingresos= saldo= money= income= earnings= revenue= profit balance=",
  spending: "gasto= gastos= gaste= egres expens spending= spent=",
  bank: "banco= bancos= bancari tarjeta= tarjetas= prestamo= prestamos= bank= banks= banking= loan= loans=",
  contract: "contrat acuerdo= acuerdos= convenio= contract agreement lease=",
  law: "abogad legal= juicio= demanda= demandas= lawyer attorney lawsuit",
  hiring: "vacante= curriculum cv= candidat empleo= empleos= hiring= recruit resume= resumes= candidate job= jobs=",
  staff: "emplead personal= nomina= nominas= trabajador plantilla= employee staff payroll",
  mail: "correo= correos= email mail= mails= bandeja= inbox=",
  call: "llamada= llamadas= llamar= llame= telefon call= calls= calling= phone",
  complaint: "queja= quejas= reclamacion= reclamaciones= reclamo= reclamos= complain",
  review: "resena= resenas= opinion= opiniones= review= reviews= rating",
  report: "informe= informes= reporte= reportes= resumen= resumenes= report= reports= summary summaries",
  sheet: "excel= planilla= hoja= hojas= spreadsheet csv=",
  website: "pagina= paginas= sitio= sitios= web= website webs= landing=",
  outage: "caid caida= averi fall= fallo= fallos= falla= fallas= error= errores= outage crash broken= bug= bugs=",
  password: "contrasena clave= claves= password passcode=",
  birthday: "cumple= cumpleanos= birthday",
  family: "familia= familiar hijo= hija= hijos= hijas= esposa= esposo= mama= papa= madre= padre= family son= daughter wife= husband mother= father= kids=",
  school: "escuel colegi universid tarea= tareas= clase= clases= school college universit homework class= classes=",
  exercise: "gimnasi gym= ejercici entrenamient rutina= exercise workout fitness",
  music: "music cancion= canciones= music= song= songs= playlist",
  news: "noticia= noticias= news= headline",
  weather: "clima= lluvia= pronostic weather forecast rain=",
};

interface Start { text: string; whole: boolean; concept: string }

const STARTS: readonly Start[] = Object.entries(CONCEPTS).flatMap(([concept, words]) =>
  [...new Set(words.split(" "))].map((entry) => (entry.endsWith("=")
    ? { text: entry.slice(0, -1), whole: true, concept }
    : { text: entry, whole: false, concept })));

const BY_INITIAL = new Map<string, Start[]>();
for (const start of STARTS) {
  const initial = start.text[0]!;
  const group = BY_INITIAL.get(initial);
  if (group) group.push(start);
  else BY_INITIAL.set(initial, [start]);
}

const plainWord = (word: string) => word.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

/** The concepts one word belongs to; none for a word that names no listed subject. */
export function wordConcepts(word: string): string[] {
  const plain = plainWord(word);
  return [...new Set((BY_INITIAL.get(plain[0] ?? "") ?? []).filter((start) => (start.whole ? plain === start.text : plain.startsWith(start.text))).map((start) => start.concept))];
}

/** "Debe llevar" says must, not owes: the verb after it is what the sentence is about. */
const MUST = /(?<!\p{L})deb(?:e|en|es|o|emos|ia|ía|ian|ían)\s+(?:de\s+)?(?=\p{L}*(?:[aei]r|ír)(?:se|me|te|nos|l[eoa]s?)?(?!\p{L}))/giu;

export function textConcepts(text: string): Set<string> {
  return new Set((text.replace(MUST, " ").match(/[\p{L}\p{N}]+/gu) ?? []).flatMap(wordConcepts));
}

/** The words that say a concept, for a text index: `whole` false matches every word that starts so. */
export function conceptWords(concept: string): { text: string; whole: boolean }[] {
  return STARTS.filter((start) => start.concept === concept).map(({ text, whole }) => ({ text, whole }));
}
