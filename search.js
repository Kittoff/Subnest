// Recherche intelligente des chaînes : nom, @pseudo, description, titres des vidéos récentes,
// langue détectée (« japon » → chaînes en japonais) et sujets (« sport » → foot, F1, basket…).
// Utilise norm() et UI_LANG (common.js).
"use strict";

// ---------- Langues ----------
// Mots qui désignent chaque langue dans une recherche (plusieurs langues), et drapeau pour l'affichage
const LANGS_INFO = {
  ja: { flag: "🇯🇵", terms: ["japon", "japonais", "japonaise", "japan", "japanese", "giappone", "giapponese", "japon", "japones", "japonesa", "日本", "日本語", "nihon", "jp"] },
  ko: { flag: "🇰🇷", terms: ["coree", "coreen", "coreenne", "korea", "korean", "corea", "coreano", "韓国", "한국", "kr", "kpop"] },
  zh: { flag: "🇨🇳", terms: ["chine", "chinois", "chinoise", "china", "chinese", "cina", "cinese", "chino", "中国", "中文"] },
  ru: { flag: "🇷🇺", terms: ["russie", "russe", "russia", "russian", "russo", "ruso", "ロシア"] },
  ar: { flag: "🇸🇦", terms: ["arabe", "arabic", "arabo", "アラビア"] },
  hi: { flag: "🇮🇳", terms: ["inde", "indien", "hindi", "india", "indian", "インド"] },
  th: { flag: "🇹🇭", terms: ["thailande", "thai", "thailand", "tailandia", "タイ"] },
  fr: { flag: "🇫🇷", terms: ["france", "francais", "francaise", "french", "francia", "francese", "frances", "フランス"] },
  en: { flag: "🇬🇧", terms: ["anglais", "anglaise", "english", "inglese", "ingles", "britannique", "americain", "usa", "uk", "英語"] },
  es: { flag: "🇪🇸", terms: ["espagnol", "espagnole", "spanish", "espanol", "spagnolo", "espagne", "spain", "mexique", "スペイン"] },
  it: { flag: "🇮🇹", terms: ["italien", "italienne", "italian", "italiano", "italie", "italy", "italia", "イタリア"] },
  de: { flag: "🇩🇪", terms: ["allemand", "allemande", "german", "deutsch", "tedesco", "aleman", "allemagne", "germany", "ドイツ"] },
  pt: { flag: "🇧🇷", terms: ["portugais", "portugaise", "portuguese", "portugues", "portoghese", "bresil", "brazil", "brasil", "portugal", "ポルトガル"] },
};

const STOPWORDS = {
  fr: ["le", "la", "les", "des", "est", "une", "pour", "avec", "dans", "je", "et", "du", "qui", "pas", "c'est", "j'ai", "sur", "mon", "vous", "nous", "ce", "au"],
  en: ["the", "and", "you", "how", "with", "for", "this", "what", "my", "is", "to", "of", "in", "on", "your", "we", "i", "it", "why", "best"],
  es: ["el", "los", "las", "que", "con", "para", "una", "por", "como", "mi", "es", "y", "del", "en", "lo", "mas", "muy"],
  it: ["il", "che", "della", "per", "con", "una", "sono", "come", "non", "gli", "di", "del", "nel", "anche", "questo", "ecco"],
  de: ["der", "die", "und", "das", "ist", "mit", "fur", "ich", "nicht", "wie", "ein", "eine", "auf", "den", "wir", "zu"],
  pt: ["o", "os", "que", "com", "para", "uma", "nao", "voce", "do", "da", "em", "no", "na", "meu", "como", "mais"],
};

// Langues détectées dans un texte (écritures non latines, puis mots courants pour les langues latines)
function detectLangs(raw) {
  const out = new Set();
  const s = String(raw || "");
  const kana = (s.match(/[\u3040-\u30ff]/g) || []).length;
  const han = (s.match(/[\u4e00-\u9fff]/g) || []).length;
  if (kana >= 2) out.add("ja");
  else if (han >= 4) out.add("zh");
  if ((s.match(/[\uac00-\ud7af]/g) || []).length >= 2) out.add("ko");
  if ((s.match(/[\u0400-\u04ff]/g) || []).length >= 6) out.add("ru");
  if ((s.match(/[\u0600-\u06ff]/g) || []).length >= 6) out.add("ar");
  if ((s.match(/[\u0900-\u097f]/g) || []).length >= 6) out.add("hi");
  if ((s.match(/[\u0e00-\u0e7f]/g) || []).length >= 6) out.add("th");
  const words = norm(s).replace(/[^a-z' ]+/g, " ").split(/\s+/).filter(Boolean);
  if (words.length >= 6) {
    const scores = Object.entries(STOPWORDS).map(([lang, list]) => {
      const set = new Set(list);
      return [lang, words.filter((w) => set.has(w)).length];
    });
    const best = Math.max(...scores.map((x) => x[1]));
    if (best >= 3) for (const [lang, n] of scores) if (n >= Math.max(3, best * 0.6)) out.add(lang);
  }
  return out;
}

// ---------- Sujets ----------
// Mots-clés multilingues (déjà sans accents, en minuscules). Un mot court est cherché comme mot entier.
const TOPICS = {
  sport: { emoji: "⚽", words: ["sport", "football", "foot", "soccer", "ligue 1", "premier league", "nba", "basket", "tennis", "rugby", "f1", "formule 1", "formula 1", "motogp", "ufc", "mma", "boxe", "boxing", "cyclisme", "velo", "running", "marathon", "golf", "hockey", "nfl", "baseball", "calcio", "futbol", "deporte", "サッカー", "野球", "スポーツ", "olympi", "highlights", "goal"] },
  fitness: { emoji: "💪", words: ["fitness", "muscu", "musculation", "workout", "gym", "crossfit", "yoga", "pilates", "bodybuilding", "entrainement", "training", "筋トレ", "diet", "regime"] },
  gaming: { emoji: "🎮", words: ["gaming", "gameplay", "jeu video", "jeux video", "videogame", "video game", "minecraft", "fortnite", "gta", "zelda", "pokemon", "nintendo", "playstation", "ps5", "xbox", "steam", "speedrun", "let's play", "lets play", "walkthrough", "esport", "league of legends", "valorant", "ゲーム", "実況", "gamer", "twitch"] },
  music: { emoji: "🎵", words: ["music", "musique", "musica", "song", "chanson", "cancion", "album", "concert", "live session", "cover", "remix", "rap", "hip hop", "jazz", "rock", "metal", "piano", "guitar", "guitare", "chitarra", "guitarra", "dj", "lofi", "lo-fi", "音楽", "歌ってみた", "official video", "clip officiel", "mv"] },
  cooking: { emoji: "🍳", words: ["cuisine", "recette", "recipe", "cooking", "cook", "chef", "patisserie", "baking", "ricetta", "cucina", "receta", "cocina", "料理", "レシピ", "restaurant", "food", "street food", "ramen", "sushi", "bbq", "barbecue", "manger", "eating"] },
  science: { emoji: "🔬", words: ["science", "sciences", "scienza", "ciencia", "physique", "physics", "chimie", "chemistry", "biologie", "biology", "astronomie", "astronomy", "espace", "space", "nasa", "math", "maths", "quantique", "quantum", "experience", "experiment", "科学", "evolution", "medecine", "medicine"] },
  tech: { emoji: "💻", words: ["tech", "technologie", "technology", "tecnologia", "smartphone", "iphone", "android", "apple", "samsung", "pc", "ordinateur", "computer", "gpu", "cpu", "unboxing", "review", "gadget", "hardware", "setup", "テック", "ガジェット"] },
  coding: { emoji: "👨‍💻", words: ["programmation", "programming", "coding", "code", "developer", "developpeur", "python", "javascript", "reactjs", "linux", "devops", "web dev", "ai", "ia", "intelligence artificielle", "artificial intelligence", "machine learning", "chatgpt", "llm"] },
  travel: { emoji: "✈️", words: ["voyage", "travel", "viaggio", "viaje", "trip", "vlog", "tourisme", "tourism", "backpack", "road trip", "visit", "visite", "city walk", "walking tour", "旅", "旅行", "観光", "ferry", "hotel"] },
  news: { emoji: "📰", words: ["news", "actualite", "actualites", "info", "infos", "journal", "notizie", "noticias", "breaking", "debat", "debate", "interview", "reportage", "documentaire", "documentary", "ニュース"] },
  politics: { emoji: "🏛️", words: ["politique", "politics", "politica", "election", "elections", "gouvernement", "government", "president", "senat", "assemblee", "parlement", "geopolitique", "geopolitics"] },
  history: { emoji: "📜", words: ["histoire", "history", "storia", "historia", "guerre", "war", "medieval", "moyen age", "antiquite", "ancient", "empire", "roman", "napoleon", "ww2", "歴史"] },
  finance: { emoji: "💰", words: ["finance", "argent", "money", "bourse", "stock", "investir", "investing", "invest", "crypto", "bitcoin", "economie", "economy", "economia", "immobilier", "real estate", "trading", "budget", "business", "entrepreneur", "投資"] },
  cars: { emoji: "🚗", words: ["voiture", "car", "cars", "auto", "automobile", "moto", "motorcycle", "supercar", "tesla", "ferrari", "porsche", "bmw", "drift", "garage", "macchina", "coche", "車", "バイク"] },
  movies: { emoji: "🎬", words: ["cinema", "film", "films", "movie", "movies", "serie", "series", "netflix", "trailer", "bande annonce", "critique", "review film", "marvel", "star wars", "映画", "ドラマ"] },
  anime: { emoji: "🌸", words: ["anime", "manga", "otaku", "one piece", "naruto", "dragon ball", "ghibli", "cosplay", "vtuber", "hololive", "アニメ", "漫画", "マンガ"] },
  humor: { emoji: "😂", words: ["humour", "humor", "comedy", "comedie", "drole", "funny", "sketch", "stand up", "standup", "parodie", "parody", "prank", "blague", "meme", "memes", "お笑い", "comico", "divertente"] },
  education: { emoji: "🎓", words: ["education", "apprendre", "learn", "learning", "cours", "course", "lesson", "lecon", "explique", "explained", "vulgarisation", "school", "ecole", "universite", "university", "imparare", "aprender", "勉強", "解説"] },
  languages: { emoji: "🗣️", words: ["langue", "language", "apprendre l'anglais", "learn english", "learn japanese", "jlpt", "vocabulaire", "vocabulary", "grammaire", "grammar", "pronunciation", "prononciation", "日本語", "英語"] },
  nature: { emoji: "🌿", words: ["nature", "animaux", "animals", "animal", "wildlife", "cat", "cats", "chaton", "chien", "dog", "dogs", "ocean", "foret", "forest", "jardin", "garden", "jardinage", "gardening", "plantes", "plants", "動物", "猫", "犬"] },
  diy: { emoji: "🛠️", words: ["diy", "bricolage", "fait maison", "homemade", "woodworking", "menuiserie", "renovation", "repair", "reparation", "restoration", "restauration", "build", "construction", "maker", "3d print", "impression 3d"] },
  beauty: { emoji: "💄", words: ["beaute", "beauty", "makeup", "maquillage", "skincare", "fashion", "outfit", "haul", "coiffure", "hair", "nails", "メイク"] },
  art: { emoji: "🎨", words: ["art", "dessin", "drawing", "draw", "painting", "peinture", "illustration", "sketchbook", "animation", "design", "sculpture", "photographie", "photography", "calligraphie", "イラスト", "絵"] },
  kids: { emoji: "🧸", words: ["enfant", "enfants", "kids", "children", "bambini", "ninos", "comptine", "nursery", "cartoon", "dessin anime", "子供"] },
  podcast: { emoji: "🎙️", words: ["podcast", "podcasts", "talk show", "emission", "episode", "discussion", "entretien", "conversation"] },
  asmr: { emoji: "🎧", words: ["asmr", "relaxing", "relaxation", "sleep", "meditation", "ambient", "ambiance", "white noise", "rain sounds"] },
  space: { emoji: "🚀", words: ["espace", "space", "nasa", "spacex", "rocket", "fusee", "astronaut", "astronaute", "planete", "planet", "galaxy", "galaxie", "telescope", "宇宙"] },
};

function topicWordMatch(text, w) {
  const ww = w.trim();
  // mots courts (≤ 3 lettres latines) : mot entier, pour éviter « art » dans « départ »
  if (/^[a-z0-9]{1,3}$/.test(ww)) return new RegExp("(^|[^a-z0-9])" + ww + "([^a-z0-9]|$)").test(text);
  return text.includes(ww);
}

function detectTopics(text) {
  const out = new Set();
  for (const [key, t] of Object.entries(TOPICS)) if (t.words.some((w) => topicWordMatch(text, w))) out.add(key);
  return out;
}

// ---------- Index ----------
function buildSearchIndex(channels, titlesById) {
  const index = {};
  for (const c of channels) {
    const vids = (titlesById[c.id] || []).join(" \n ");
    const raw = [c.title, c.description || "", vids].join(" \n ");
    const text = {
      title: norm(c.title),
      handle: norm(c.handle),
      desc: norm(c.description || ""),
      vids: norm(vids),
    };
    const all = text.title + " " + text.handle + " " + text.desc + " " + text.vids;
    index[c.id] = { text, all, langs: detectLangs(raw), topics: detectTopics(all), hasVideos: !!vids };
  }
  return index;
}

// Ce que désigne un mot de la recherche : sujets et langues
function interpretToken(tok) {
  const topics = new Set();
  const langs = new Set();
  if (tok.length >= 3 || /[^\x00-\x7f]/.test(tok)) {
    for (const [key, t] of Object.entries(TOPICS)) {
      const label = norm(tr("topic_" + key));
      if (key.startsWith(tok) || label.startsWith(tok) || t.words.some((w) => w.trim() === tok || (tok.length >= 4 && w.startsWith(tok)))) topics.add(key);
    }
    for (const [lang, info] of Object.entries(LANGS_INFO)) {
      const name = norm(langName(lang));
      if (name.startsWith(tok) || info.terms.some((t) => t === tok || (tok.length >= 4 && t.startsWith(tok)))) langs.add(lang);
    }
  }
  return { topics, langs };
}

// Recherche : chaque mot doit correspondre (nom, description, vidéos, sujet ou langue). Renvoie [{c, score, reasons}]
function smartSearch(list, index, query) {
  const toks = norm(query).split(/\s+/).filter(Boolean);
  if (!toks.length) return list.map((c) => ({ c, score: 0, reasons: [] }));
  const meanings = toks.map((t) => ({ t, ...interpretToken(t) }));
  const out = [];
  for (const c of list) {
    const ix = index[c.id];
    if (!ix) continue;
    let score = 0;
    const reasons = new Set();
    let ok = true;
    for (const m of meanings) {
      let s = 0;
      if (ix.text.title.includes(m.t)) s += 6;
      if (ix.text.handle.includes(m.t)) s += 4;
      if (ix.text.desc.includes(m.t)) s += 2;
      if (ix.text.vids.includes(m.t)) s += 1;
      for (const l of m.langs) if (ix.langs.has(l)) { s += 3; reasons.add("lang:" + l); }
      for (const k of m.topics) if (ix.topics.has(k)) { s += 2; reasons.add("topic:" + k); }
      if (!s) {
        ok = false;
        break;
      }
      score += s;
    }
    if (ok) out.push({ c, score, reasons: [...reasons] });
  }
  return out.sort((a, b) => b.score - a.score);
}

function langName(code) {
  try {
    const n = new Intl.DisplayNames([UI_LANG], { type: "language" }).of(code);
    return n ? n.charAt(0).toUpperCase() + n.slice(1) : code;
  } catch (_) {
    return code;
  }
}

function reasonLabel(r) {
  const [kind, key] = r.split(":");
  if (kind === "lang") return (LANGS_INFO[key] ? LANGS_INFO[key].flag + " " : "") + langName(key);
  return (TOPICS[key] ? TOPICS[key].emoji + " " : "") + tr("topic_" + key);
}

// Filtres rapides : langues et sujets les plus présents parmi les chaînes données
function quickFilterChips(list, index, uiLangCode) {
  const langs = {};
  const topics = {};
  for (const c of list) {
    const ix = index[c.id];
    if (!ix) continue;
    ix.langs.forEach((l) => (langs[l] = (langs[l] || 0) + 1));
    ix.topics.forEach((t) => (topics[t] = (topics[t] || 0) + 1));
  }
  const base = (uiLangCode || "").split("-")[0];
  const L = Object.entries(langs).filter(([l, n]) => n >= 1 && l !== base).sort((a, b) => b[1] - a[1]).slice(0, 5)
    .map(([l, n]) => ({ q: langName(l), label: `${LANGS_INFO[l] ? LANGS_INFO[l].flag + " " : ""}${langName(l)}`, n }));
  const T = Object.entries(topics).filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 10)
    .map(([k, n]) => ({ q: tr("topic_" + k), label: `${TOPICS[k].emoji} ${tr("topic_" + k)}`, n }));
  return [...L, ...T];
}

if (typeof module !== "undefined") module.exports = { detectLangs, detectTopics, buildSearchIndex, smartSearch, interpretToken };
