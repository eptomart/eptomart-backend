// HSN codes for Express products. When nobody has entered one we suggest the likely 4-digit heading from the product name and flag it
// `hsnAuto` so it can be verified. If the name is not clearly one of the things below we return null — a blank code that somebody fills
// in is better than a wrong one printed on a GST invoice.
//
// Order matters: the FIRST match wins, so what the product IS (oil, powder, juice, soap) is decided before what it is made from.
const RULES = [
  // ── Named products that would otherwise be caught by a rule further down ──
  [/\bbutter\s?fruit\b/, '0804'],                                   // avocado
  [/\bbutter\s?milk\b/, '0403'],
  [/\bbanana (flower|stem)s?\b/, '0709'],
  [/\bgarlic cloves?\b/, '0703'],
  [/\b(dry|dried|red|kashmiri) (red )?(chilli|chillies|chili|chilies)\b(?! (sauce|paste|pickle|chutney|oil))/, '0904'],
  [/\bice\s?creams?\b/, '2105'],
  [/\b(ketchup|tomato sauce)\b/, '2103'],
  [/\b(jam|marmalade)s?\b/, '2007'],
  [/\b(coconut|badam|almond|soy|soya|oat|rose|flavou?red)\s?milk\b/, null],
  [/\bmilk\s?(shake|powder|sweet|cake|chocolate)s?\b/, null],
  [/\bpeanut butter\b/, null],

  // ── Not food, or prepared/processed food: the heading depends on details a name does not give ──
  [/\b(soaps?|shampoos?|conditioner|detergents?|dish\s?wash|hand\s?wash|face\s?wash|body\s?wash|cleaners?|lotion|perfume|deodorant|tooth\s?(paste|brush)|sanitizer|incense|agarbatti|camphor|candles?|phenyl|bleach|brush|plates?|cups?|covers?|bags?|tissues?|flowers?|garlands?|plants?|leaf plates?)\b/, null],
  [/\b(baskets?|hampers?|gifts?|combos?|assorted)\b/, null],
  [/\b(juices?)\b/, '2009'],
  [/\b(pickles?|chips|crisps|sauces?|soups?|pastes?|purees?|syrups?|squash|chutney|thokku|jelly|candy|candies|chocolates?|sweets|halwa|laddu|murukku|mixture|snacks?|biryani|briyani|fried|fry|roast(ed)?|baked|cooked|instant|ready|frozen|dried|dry fruits?|dehydrated|pulao|kheer|payasam|noodles|pasta|vermicelli|semiya|poha|aval|flakes|oats|papads?|appalam|vinegar|baking|drinks?|sodas?|beverages?|eggless)\b/, null],
  [/\b(lemon|curd|tomato|coconut|tamarind|jeera|veg|vegetable) rice\b/, null],

  // ── Oils ──
  [/\bhair oil\b/, null],
  [/\bcoconut oil\b/, '1513'], [/\b(groundnut|peanut) oil\b/, '1508'], [/\bsunflower oil\b/, '1512'], [/\bolive oil\b/, '1509'],
  [/\bpalm ?oil\b/, '1511'], [/\bmustard oil\b/, '1514'], [/\b(sesame|gingelly|til) oil\b/, '1515'], [/\brice bran oil\b/, '1515'],
  [/\boils?\b/, null],

  // ── Flours, spices and other powders ──
  [/\b(atta|maida|wheat flour)\b/, '1101'], [/\b(rava|sooji|suji|semolina)\b/, '1103'], [/\b(rice|ragi|corn) flour\b/, '1102'], [/\b(besan|gram flour)\b/, '1106'],
  [/\bflours?\b/, null],
  [/\b(chilli|chili|chilly|pepper) powder\b/, '0904'], [/\b(black|white) pepper\b|\bpeppercorns?\b/, '0904'],
  [/\b(cumin|jeera|fennel|sombu)\b/, '0909'], [/\bcoriander (seeds?|powder)\b/, '0909'],
  [/\bcardamoms?\b/, '0908'], [/\bcloves?\b/, '0907'], [/\bcinnamon\b/, '0906'],
  [/\bmasalas?\b/, '0910'], [/\bturmeric\b/, '0910'],
  [/\bpowders?\b/, null],
  [/\b(sesame|mustard) seeds?\b/, '1207'], [/\bseeds?\b/, null],

  // ── Dairy, eggs, meat, fish ──
  [/\b(paneer|cheese)\b/, '0406'], [/\b(butter|ghee)\b(?! beans?\b)/, '0405'], [/\b(curd|yogurt|yoghurt)\b/, '0403'], [/\bmilk\b/, '0401'],
  [/\b(eggs?)\b/, '0407'], [/\b(chicken|broiler)\b/, '0207'], [/\b(mutton|lamb|goat)\b/, '0204'],
  [/\b(prawns?|shrimps?|crabs?|lobsters?)\b/, '0306'], [/\bsquids?\b/, '0307'], [/\bfish\b/, '0302'],

  // ── Vegetables whose name contains another product ──
  [/\bsweet\s?potato(es)?\b|\b(yams?|tapioca|cassava|colocasia)\b/, '0714'],
  [/\b(banana|curry) lea(f|ves)\b/, null], [/\blemon\s?grass\b/, null], [/\brose water\b/, null],
  [/\b(sweet|baby) corns?\b/, '0709'], [/\b\w+ gourds?\b/, '0709'],
  [/\bmango ginger\b/, null], [/\bginger\b/, '0910'],
  [/\b(bell pepper|green (chilli|chillies|chili|chilies))\b/, '0709'],

  // ── Pulses, grains, nuts, other groceries ──
  [/\b(dal|dhal|lentils?|chickpeas?|rajma|pulses?|(green|black|bengal|horse) gram)\b/, '0713'],
  [/\b(basmati|rice)\b/, '1006'],
  [/\b(coconuts?|cashews?|cashewnuts?)\b/, '0801'], [/\b(almonds?|badam|walnuts?|pistachios?|pista)\b/, '0802'], [/\b(groundnuts?|peanuts?)\b/, '1202'], [/\braisins?\b/, '0806'],
  [/\b(sugar|jaggery)\b/, '1701'], [/\bsalt\b/, '2501'], [/\bhoney\b/, '0409'],
  [/\bcoffee\b/, '0901'], [/\btea\b/, '0902'],
  [/\b(biscuits?|cookies?|breads?|buns?|cakes?|rusks?)\b/, '1905'],

  // ── Fruit ──
  [/\b(bananas?|plantains?)\b/, '0803'],
  [/\b(mango(es)?|guavas?|pineapples?|avocados?|dates|figs?)\b/, '0804'],
  [/\b(oranges?|lemons?|limes?|mosambi|citrus|grapefruits?)\b/, '0805'], [/\bgrapes?\b/, '0806'],
  [/\b(melons?|watermelons?|muskmelons?|papayas?)\b/, '0807'], [/\bcustard apples?\b/, '0810'], [/\b(apples?|pears?)\b/, '0808'],
  [/\b(pomegranates?|kiwis?|strawberr(y|ies)|dragon\s?fruits?|jackfruits?|sapotas?)\b/, '0810'],

  // ── Vegetables ──
  [/\bpotato(es)?\b/, '0701'], [/\btomato(es)?\b/, '0702'], [/\b(onions?|garlic|shallots?|leeks?)\b/, '0703'],
  [/\b(cabbages?|cauliflowers?|broccoli)\b/, '0704'], [/\blettuces?\b/, '0705'], [/\b(carrots?|beetroots?|radish(es)?|turnips?)\b/, '0706'],
  [/\b(cucumbers?|gherkins?)\b/, '0707'], [/\b(beans?|peas)\b/, '0708'],
  [/\b(brinjals?|eggplants?|capsicums?|chilli|chillies|chili|chilies|pumpkins?|okra|ladies\s?fingers?|bhindi|drumsticks?|mushrooms?|spinach|palak|keerai|greens|coriander|mint)\b/, '0709'],
];

// Only when the name itself says nothing: a category that means exactly one heading.
const CATEGORY_RULES = [[/^(fresh )?vegetables?$/, '0709'], [/^(fresh )?fruits?$/, '0810']];

const valid = (h) => /^\d{4,8}$/.test(String(h || '').trim());

/** Likely heading for a product, or null when it is not clear. */
function guessHsn(name, category) {
  const text = String(name || '').toLowerCase();
  for (const [re, code] of RULES) if (re.test(text)) return code;
  const cat = String(category || '').trim().toLowerCase();
  if (text.trim()) for (const [re, code] of CATEGORY_RULES) if (re.test(cat)) return code;
  return null;
}
module.exports = { guessHsn, valid };
