require("dotenv").config();
const {
  MongoClient,
  ServerApiVersion
} = require("mongodb");
const fs = require("fs");

const mongoUrl = process.env.MONGO_URL;
const mongo_database = 'Benefits'
const mongo_collection = 'MERCADOPAGO'

const BASE = "https://www.promoarg.com/api/promotions";
const BANK = "mercadopago";             // null o "" para traer TODOS los bancos
const LIMIT = 24;                       // tamaño de página observado
const DELAY_MS = 350;                   // pausa entre requests para no martillar
const MAX_PAGES = 500;                  // tope de seguridad

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Headers tipo navegador. Si la API exige cookie/token, copialo
// desde DevTools (pestaña Network -> request -> Headers) y pegalo acá.
const HEADERS = {
  "Accept": "application/json",
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
    "(KHTML, like Gecko) Chrome/124.0 Safari/537.36",
  // "Cookie": "PEGAR_ACA_SI_HACE_FALTA",
  // "Authorization": "Bearer PEGAR_ACA_SI_HACE_FALTA",
};

async function fetchPage(page) {
  const params = new URLSearchParams({ page: String(page), limit: String(LIMIT) });
  if (BANK) params.set("banks", BANK);
  const url = `${BASE}?${params.toString()}`;
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} en page=${page} (${url})`);
  }
  return res.json();
}

/**
 * Normaliza la respuesta sin importar cómo venga envuelta.
 * Devuelve { items: [], total?: number }.
 */
function extractItems(payload) {
  if (Array.isArray(payload)) return { items: payload };
  const items =
    payload.promotions ??
    payload.data ??
    payload.results ??
    payload.items ??
    [];
  const total =
    payload.total ??
    payload.totalCount ??
    payload.count ??
    payload?.pagination?.total ??
    undefined;
  return { items, total };
}

async function scrapeAll() {
  const all = [];
  const seen = new Set();
  let page = 1;
  let total;

  console.log("Scrapeando PromoArg...\n");

  while (page <= MAX_PAGES) {
    let payload;
    try {
      payload = await fetchPage(page);
    } catch (err) {
      console.error(`Error en page ${page}: ${err.message}`);
      break;
    }

    const { items, total: t } = extractItems(payload);
    if (t !== undefined) total = t;

    if (!items.length) {
      console.log(`Page ${page}: vacía -> fin.`);
      break;
    }

    let nuevos = 0;
    for (const it of items) {
      // dedup por id si existe, si no por JSON
      const id = it.id ?? it._id ?? it.slug ?? JSON.stringify(it);
      if (seen.has(id)) continue;
      seen.add(id);
      it.promoId = id;
      all.push(it);
      nuevos++;
    }

    console.log(
      `Page ${page}: ${items.length} traídas, ${nuevos} nuevas ` +
      `(acumulado ${all.length}${total ? ` / ${total}` : ""})`
    );

    // condiciones de corte
    if (items.length < LIMIT) {
      console.log("Última página (menos del límite). Fin.");
      break;
    }
    if (total && all.length >= total) {
      console.log("Alcanzado el total reportado. Fin.");
      break;
    }

    page++;
    await sleep(DELAY_MS);
  }

  return all;
}

async function run() {
  console.log("app start")
  try {
    const client = new MongoClient(mongoUrl, { useNewUrlParser: true, useUnifiedTopology: true, serverApi: ServerApiVersion.v1 });
    await client.connect();
    console.log("client connected")

    const okArray = await scrapeAll();

    if (!okArray.length) {
      console.log("No se encontraron promociones. No se actualiza MongoDB.");
      process.exit(1);
    }

    const updateOps = okArray.map((item) => ({
      updateOne: {
        filter: { promoId: item.promoId },
        update: { $set: item },
        upsert: true
      }
    }));
    const resp = await client.db(mongo_database).collection(mongo_collection).bulkWrite(updateOps)
    console.log("Data upserted to MongoDB", resp)
    console.log(`\nListo: ${okArray.length} promociones${BANK ? ` (${BANK})` : ""}`)
    fs.writeFile('temp/okFile.json', JSON.stringify(okArray), function (err) {
      if (err) throw err;
      console.log('Array saved to file!');
      process.exit();
    });
  } catch (error) {
    console.log("error MercadoPago", error);
  }
}
run().catch(console.dir);
