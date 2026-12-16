// Ninho Circular — sugere o título da peça a partir das fotos (Google Gemini, nível gratuito).
// Segredo necessário no Supabase: GEMINI_API_KEY. Opcional: GEMINI_MODEL.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const TIPOS = ["Body", "Romper", "Macacão", "Conjunto", "Vestido", "Camiseta", "Blusa", "Camisa", "Calça", "Shorts", "Saia", "Casaco", "Pijama", "Calçado", "Acessório", "Outro"];
const PROMPT = `Você cataloga roupas infantis usadas para a vitrine de um brechó. As fotos mostram UMA mesma peça.
Responda somente com JSON, neste formato:
{"titulo": "...", "tipo": "...", "cor": "...", "marca": "..."}
- titulo: título curto de vitrine em português do Brasil, no máximo 45 caracteres. Comece pelo tipo da peça, depois a marca (só se estiver legível na etiqueta ou na estampa), depois a cor ou a estampa. Sem tamanho, sem preço, sem emojis, sem ponto final.
- tipo: exatamente um destes: ${TIPOS.join(", ")}.
- cor: cor principal, em uma ou duas palavras.
- marca: a marca, somente se estiver legível; caso contrário, "".`;

const json = (obj: unknown, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { ...CORS, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ erro: "Método não permitido." }, 405);

  // só quem está logado no painel pode usar
  const auth = req.headers.get("Authorization") || "";
  const apikey = req.headers.get("apikey") || Deno.env.get("SUPABASE_ANON_KEY") || "";
  const u = await fetch(Deno.env.get("SUPABASE_URL") + "/auth/v1/user", { headers: { Authorization: auth, apikey } });
  if (!u.ok) return json({ erro: "Faça login no painel para usar a sugestão." }, 401);

  const chave = Deno.env.get("GEMINI_API_KEY");
  if (!chave) return json({ erro: "Falta cadastrar o segredo GEMINI_API_KEY no Supabase." }, 500);

  let imagens: string[] = [];
  let instrucoes = PROMPT;
  let pedidos: string[] = [];
  let config: Record<string, unknown> = {};
  try {
    const b = await req.json();
    imagens = (Array.isArray(b.imagens) ? b.imagens : []).filter((x: unknown) => typeof x === "string" && x.length < 2_000_000).slice(0, 3);
    // o painel pode mandar as instruções; assim dá para ajustar o estilo do título sem publicar a função de novo
    if (typeof b.prompt === "string" && b.prompt.length > 20 && b.prompt.length < 4000) instrucoes = b.prompt;
    // o painel também pode indicar os modelos (em ordem de preferência) e ajustes de geração
    if (Array.isArray(b.modelos)) pedidos = b.modelos.filter((m: unknown) => typeof m === "string" && /^gemini-[\w.\-]{1,60}$/.test(m)).slice(0, 6);
    if (b.config && typeof b.config === "object" && !Array.isArray(b.config)) config = b.config;
  } catch (_) { /* corpo inválido */ }
  if (!imagens.length) return json({ erro: "Envie pelo menos uma foto." }, 400);

  const corpo = JSON.stringify({
    contents: [{ parts: [...imagens.map((d) => ({ inline_data: { mime_type: "image/jpeg", data: d } })), { text: instrucoes }] }],
    generationConfig: { responseMimeType: "application/json", ...config },
  });
  // os "lite" vêm primeiro: respondem em poucos segundos; os demais ficam de reserva
  const modelos = [...new Set([...pedidos, Deno.env.get("GEMINI_MODEL"), "gemini-3.5-flash-lite", "gemini-flash-lite-latest", "gemini-3.6-flash", "gemini-flash-latest"].filter(Boolean))] as string[];

  let ultimo = "";
  for (const m of modelos) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`, {
      method: "POST", headers: { "x-goog-api-key": chave, "Content-Type": "application/json" }, body: corpo,
    });
    if (!r.ok) { ultimo = `${m}: ${r.status}`; if ([400, 404, 429, 500, 503].includes(r.status)) continue; break; }
    const d = await r.json();
    const txt = (d?.candidates?.[0]?.content?.parts || []).map((p: { text?: string }) => p.text || "").join("").replace(/^```(?:json)?|```$/gm, "").trim();
    try {
      const o = JSON.parse(txt);
      return json({
        titulo: String(o.titulo || "").slice(0, 80),
        tipo: TIPOS.includes(o.tipo) ? o.tipo : "",
        cor: String(o.cor || "").slice(0, 30),
        marca: String(o.marca || "").slice(0, 40),
        modelo: m,
      });
    } catch (_) { ultimo = `${m}: resposta fora do formato`; }
  }
  const limite = ultimo.includes("429");
  return json({ erro: limite ? "O limite gratuito do Google acabou por agora. Tente mais tarde." : "Não consegui ler a foto agora.", detalhe: ultimo }, limite ? 429 : 502);
});
