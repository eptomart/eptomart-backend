// Multilingual helpers for product search: normalisation, Tamil / Hindi script → Latin transliteration,
// a phonetic key for Tanglish spellings (thakkali ≈ takali ≈ thakali), and a synonym / group dictionary so
// "பூ", "poo", "phool" and "flowers" all mean the same thing — and a query for one item can suggest its relatives.
const { levenshtein } = require('./fuzzySearch');

// ── transliteration (good enough for matching, not for display) ─────────────
const TA_V = { 'அ': 'a', 'ஆ': 'aa', 'இ': 'i', 'ஈ': 'ee', 'உ': 'u', 'ஊ': 'oo', 'எ': 'e', 'ஏ': 'ae', 'ஐ': 'ai', 'ஒ': 'o', 'ஓ': 'o', 'ஔ': 'au' };
const TA_C = { 'க': 'k', 'ங': 'ng', 'ச': 's', 'ஞ': 'nj', 'ட': 't', 'ண': 'n', 'த': 'th', 'ந': 'n', 'ப': 'p', 'ம': 'm', 'ய': 'y', 'ர': 'r', 'ல': 'l', 'வ': 'v', 'ழ': 'zh', 'ள': 'l', 'ற': 'r', 'ன': 'n', 'ஜ': 'j', 'ஷ': 'sh', 'ஸ': 's', 'ஹ': 'h' };
const TA_M = { 'ா': 'aa', 'ி': 'i', 'ீ': 'ee', 'ு': 'u', 'ூ': 'oo', 'ெ': 'e', 'ே': 'ae', 'ை': 'ai', 'ொ': 'o', 'ோ': 'o', 'ௌ': 'au' };
const HI_V = { 'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo', 'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au' };
const HI_C = { 'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n', 'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n', 'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm', 'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'श': 'sh', 'ष': 'sh', 'स': 's', 'ह': 'h' };
const HI_M = { 'ा': 'aa', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo', 'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au' };

function translitIndic(text) {
  let out = ''; const chars = [...String(text)];
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i], n = chars[i + 1];
    if (c in TA_V) out += TA_V[c];
    else if (c in TA_C) { out += TA_C[c]; if (n === '்') i++; else if (n in TA_M) { out += TA_M[n]; i++; } else out += 'a'; }
    else if (c in HI_V) out += HI_V[c];
    else if (c in HI_C) {
      out += HI_C[c];
      if (n === '्') i++;                                   // halant: no inherent vowel
      else if (n in HI_M) { out += HI_M[n]; i++; }          // vowel sign
      else if (n !== undefined && n in HI_C) out += 'a';    // inherent 'a' only between consonants (word-final 'a' is silent in Hindi)
    } else if (c === 'ं' || c === 'ँ') out += 'n';
    else out += c;
  }
  return out;
}
const hasIndic = (s) => /[஀-௿ऀ-ॿ]/.test(s);

// ── normalisation ───────────────────────────────────────────────────────────
function norm(s) {
  const t = String(s || '').toLowerCase();
  const base = hasIndic(t) ? translitIndic(t.normalize('NFC')) : t.normalize('NFKD').replace(/[̀-ͯ]/g, '');
  return base.replace(/[^a-z0-9]+/g, ' ').trim();
}
// Phonetic key for Latin text — collapses the usual Tamil / Hindi / English romanisation variants
function phon(s) {
  return norm(s)
    .replace(/chh/g, 'c').replace(/ch/g, 'c').replace(/ph/g, 'f').replace(/bh/g, 'b').replace(/dh/g, 'd').replace(/th/g, 't').replace(/kh/g, 'k').replace(/gh/g, 'g').replace(/sh/g, 's')
    .replace(/zh/g, 'l').replace(/w/g, 'v').replace(/z/g, 's').replace(/x/g, 'ks').replace(/q/g, 'k').replace(/ck/g, 'k').replace(/oo/g, 'u').replace(/ee/g, 'i').replace(/aa/g, 'a').replace(/ae/g, 'e').replace(/ou/g, 'u')
    .replace(/([a-z])\1+/g, '$1');
}

// ── dictionary: canonical English term → variants (Tamil, Tanglish, Hindi, common spellings) ──────────
const SYN = {
  flowers: 'flower flowers poo pookal pu phool phul pushpam பூ பூக்கள் फूल bouquet floral garland maalai',
  rose: 'rose roja ரோஜா गुलाब gulab', jasmine: 'jasmine malli mullai மல்லி முல்லை चमेली', marigold: 'marigold chendumalli sevanthi செண்டுமல்லி गेंदा genda', lotus: 'lotus thamarai தாமரை कमल kamal',
  tomato: 'tomato tomatoes thakkali takkali தக்காளி टमाटर tamatar', onion: 'onion onions vengayam venkayam வெங்காயம் प्याज pyaz', 'small onion': 'shallot sambar onion chinna vengayam சின்ன வெங்காயம்',
  potato: 'potato potatoes urulai urulaikizhangu உருளை உருளைக்கிழங்கு आलू aloo', carrot: 'carrot gajar கேரட் गाजर', beans: 'beans bean avarai பீன்ஸ்', brinjal: 'brinjal eggplant aubergine kathirikai கத்தரிக்காய் बैंगन baingan',
  cabbage: 'cabbage muttaikose முட்டைக்கோஸ்', cauliflower: 'cauliflower gobi kobi காலிஃபிளவர்', cucumber: 'cucumber vellarikai வெள்ளரிக்காய் खीरा kheera', 'ladies finger': 'okra ladyfinger bhindi vendakkai வெண்டைக்காய் भिंडी',
  drumstick: 'drumstick murungai முருங்கை', spinach: 'spinach palak keerai kerai கீரை पालक', coriander: 'coriander cilantro kothamalli kothumalli கொத்தமல்லி धनिया dhania', 'curry leaves': 'curry leaf karivepilai kariveppilai கறிவேப்பிலை',
  mint: 'mint pudina புதினா पुदीना', ginger: 'ginger inji இஞ்சி अदरक adrak', garlic: 'garlic poondu பூண்டு लहसुन lahsun', 'green chilli': 'chilli chili milagai பச்சை மிளகாய் मिर्च mirch', capsicum: 'capsicum bellpepper kudaimilagai குடைமிளகாய் शिमला',
  beetroot: 'beetroot beet பீட்ரூட் चुकंदर', radish: 'radish mullangi முள்ளங்கி मूली mooli', pumpkin: 'pumpkin poosanikai பூசணி कद्दू', lemon: 'lemon lime elumichai எலுமிச்சை नींबू nimbu', coconut: 'coconut thengai தேங்காய் नारियल nariyal',
  banana: 'banana plantain vazhaipazham vazhai வாழைப்பழம் केला kela', mango: 'mango maambazham mampazham மாம்பழம் आम aam', apple: 'apple seb ஆப்பிள் सेब', orange: 'orange narangi ஆரஞ்சு संतरा santra', grapes: 'grape grapes draksha thiratchai திராட்சை अंगूर angoor', papaya: 'papaya pappali பப்பாளி पपीता papita',
  pomegranate: 'pomegranate madhulai மாதுளை अनार anar', watermelon: 'watermelon tharbooshani தர்பூசணி तरबूज tarbuj', pineapple: 'pineapple anasi அன்னாசி अनानास', guava: 'guava koyya koyyapazham கொய்யா अमरूद amrud',
  chicken: 'chicken kozhi koli கோழி चिकन murgi', mutton: 'mutton goat aadu attu मटन', fish: 'fish meen மீன் मछली machli', prawn: 'prawn prawns shrimp eral iral இறால் झींगा', egg: 'egg eggs muttai முட்டை अंडा anda',
  milk: 'milk paal பால் दूध doodh', curd: 'curd yogurt yoghurt thayir தயிர் दही dahi', paneer: 'paneer cottage cheese பன்னீர் पनीर', butter: 'butter vennai வெண்ணெய் मक्खन makhan', cheese: 'cheese cheez சீஸ்', bread: 'bread bun pav பிரட் ब्रेड',
  vegetables: 'vegetables vegetable veg veggies kaikari kaaikari sabzi sabji காய்கறி காய்கறிகள் सब्जी', fruits: 'fruits fruit pazham palam phal பழம் பழங்கள் फल', leafy: 'greens leafy keerai கீரை', proteins: 'protein proteins meat nonveg non veg', dairy: 'dairy',
  rice: 'rice arisi அரிசி चावल chawal', dal: 'dal dhal paruppu பருப்பு दाल lentil', sugar: 'sugar sakkarai சர்க்கரை चीनी cheeni', oil: 'oil ennai எண்ணெய் तेल tel', hamper: 'hamper gift gifts basket gifting பரிசு उपहार',
};
// Related groups → used to suggest similar items when the exact item is not available
const GROUPS = {
  flowers: ['flowers', 'rose', 'jasmine', 'marigold', 'lotus', 'hamper'],
  vegetables: ['tomato', 'onion', 'small onion', 'potato', 'carrot', 'beans', 'brinjal', 'cabbage', 'cauliflower', 'cucumber', 'ladies finger', 'drumstick', 'beetroot', 'radish', 'pumpkin', 'capsicum', 'green chilli', 'ginger', 'garlic'],
  leafy: ['spinach', 'coriander', 'mint', 'curry leaves', 'green chilli', 'lemon'],
  fruits: ['banana', 'mango', 'apple', 'orange', 'grapes', 'papaya', 'pomegranate', 'watermelon', 'pineapple', 'guava', 'lemon', 'coconut'],
  proteins: ['chicken', 'mutton', 'fish', 'prawn', 'egg'],
  dairy: ['milk', 'curd', 'paneer', 'butter', 'cheese', 'bread', 'egg'],
  staples: ['rice', 'dal', 'sugar', 'oil'],
};

// variant (normalised, Latin) → canonical term; '~'+phonetic key as a second lookup
const VARIANT = new Map();
const addVariant = (v, canon) => { const k = norm(v); if (!k) return; if (!VARIANT.has(k)) VARIANT.set(k, canon); const p = '~' + phon(v); if (!VARIANT.has(p)) VARIANT.set(p, canon); };
for (const [canon, list] of Object.entries(SYN)) { addVariant(canon, canon); for (const v of list.split(/\s+/)) addVariant(v, canon); }
const groupOf = (canon) => Object.entries(GROUPS).filter(([, m]) => m.includes(canon)).map(([g]) => g);

/** Resolve one query word / phrase to a canonical term (exact variant, or same phonetic form). */
function canonicalOf(token) {
  const n = norm(token); if (!n) return null;
  return VARIANT.get(n) || VARIANT.get('~' + phon(n)) || null;
}

/**
 * Understand a query: tokens, canonical terms found (any language), Latin forms to match against, and the
 * groups those terms belong to (for "similar items" suggestions).
 */
function analyse(q) {
  const raw = String(q || '').trim();
  const n = norm(raw);
  const tokens = n.split(/\s+/).filter(Boolean);
  const canon = new Set();
  const whole = canonicalOf(n); if (whole) canon.add(whole);
  for (let i = 0; i < tokens.length; i++) {
    const c2 = tokens[i + 1] ? canonicalOf(tokens[i] + ' ' + tokens[i + 1]) : null;
    if (c2) { canon.add(c2); i++; continue; }
    const c = canonicalOf(tokens[i]); if (c) canon.add(c);
  }
  const terms = new Set(tokens);
  for (const c of canon) {
    terms.add(c);
    for (const v of SYN[c].split(/\s+/)) { const nv = norm(v); if (nv) terms.add(nv); }
  }
  const groups = new Set();
  for (const c of canon) {
    groupOf(c).forEach(g => groups.add(g));
    // a category word ("flowers", "vegetables") means every member of it
    if (GROUPS[c]) { groups.add(c); for (const m of GROUPS[c]) { terms.add(m); for (const v of (SYN[m] || '').split(/\s+/)) { const nv = norm(v); if (nv) terms.add(nv); } } }
  }
  // related = other members of the same group(s) that the query itself didn't name (for "similar items" suggestions)
  const related = new Set();
  for (const g of groups) for (const m of GROUPS[g]) if (!terms.has(norm(m))) related.add(norm(m));
  return { related: [...related], raw, norm: n, tokens, canon: [...canon], terms: [...terms], phon: tokens.map(phon), groups: [...groups], indic: hasIndic(raw) };
}

/** Score an item's text fields against an analysed query: 0 = no match, ~1 = exact, lower = near / phonetic / synonym. */
function scoreText(ctx, fields) {
  let best = 0;
  const texts = fields.map(norm).filter(Boolean);
  for (const t of texts) {
    const tw = t.split(' '), tp = tw.map(phon);
    // 1) the whole query is the text / one of its words / a prefix / contained
    if (ctx.norm && t === ctx.norm) best = Math.max(best, 1);
    else if (ctx.norm && (tw.includes(ctx.norm) || t.startsWith(ctx.norm + ' '))) best = Math.max(best, 0.95);
    else if (ctx.norm.length >= 3 && t.includes(ctx.norm)) best = Math.max(best, 0.85);
    // 2) every query token finds a word (exact / prefix / typo / same sound) in this text
    let sum = 0, ok = ctx.tokens.length > 0;
    for (let k = 0; k < ctx.tokens.length && ok; k++) {
      const tok = ctx.tokens[k], pk = ctx.phon[k]; let b = 0;
      for (let j = 0; j < tw.length; j++) {
        const w = tw[j];
        if (w === tok) b = Math.max(b, 1);
        else if (tok.length >= 3 && (w.startsWith(tok) || (tok.startsWith(w) && w.length >= 4))) b = Math.max(b, 0.9);
        else if (pk.length >= 3 && tp[j] === pk) b = Math.max(b, 0.85);                          // same sound (Tanglish spellings)
        else {
          const L = Math.max(tok.length, w.length), d = levenshtein(tok, w);
          if (L >= 4 && d <= (L <= 6 ? 1 : 2)) b = Math.max(b, 0.8 - 0.1 * d);                    // typo
          else if (pk.length >= 4 && tp[j].length >= 4 && levenshtein(pk, tp[j]) <= 1) b = Math.max(b, 0.7);   // phonetic typo
        }
      }
      if (!b) ok = false; else sum += b;
    }
    if (ok) best = Math.max(best, (sum / ctx.tokens.length) * 0.95);
    // 3) translation / synonym: the text contains a word meaning the same thing (e.g. "பூ" → "Rose", "Flowers")
    for (const term of ctx.terms) {
      if (term && !ctx.tokens.includes(term) && (t === term || tw.includes(term))) { best = Math.max(best, 0.8); break; }
    }
  }
  return best;
}

/** 0.45 when the text is a RELATED item (same group as the query) — used only to suggest alternatives. */
function scoreRelated(ctx, fields) {
  if (!ctx.related?.length) return 0;
  for (const f of fields) { const t = norm(f); if (!t) continue; const tw = t.split(' '); for (const r of ctx.related) if (t === r || tw.includes(r) || (r.includes(' ') && t.includes(r))) return 0.45; }
  return 0;
}

module.exports = { scoreRelated, norm, phon, analyse, scoreText, canonicalOf, groupOf, GROUPS, SYN, translitIndic };
