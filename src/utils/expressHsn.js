// HSN codes for Express products. Every product must carry a valid 4–8 digit HSN; when nobody has entered one we assign the most
// likely heading from the name/category and flag it `hsnAuto` so the owner can verify it.
const RULES = [
  [/\b(milk|curd|yogurt|yoghurt|buttermilk|paneer|cheese|butter|ghee|cream)\b/i, '0401'],
  [/\b(egg|eggs)\b/i, '0407'],
  [/\b(chicken|broiler|poultry)\b/i, '0207'],
  [/\b(mutton|lamb|goat|beef)\b/i, '0204'],
  [/\b(fish|prawn|shrimp|crab|squid|seafood)\b/i, '0302'],
  [/\b(banana|plantain)\b/i, '0803'],
  [/\b(mango|guava|papaya|pineapple|avocado)\b/i, '0804'],
  [/\b(orange|lemon|lime|mosambi|sweet lime|citrus|grapefruit)\b/i, '0805'],
  [/\b(grape|grapes)\b/i, '0806'],
  [/\b(apple|pear)\b/i, '0808'],
  [/\b(melon|watermelon|muskmelon)\b/i, '0807'],
  [/\b(pomegranate|kiwi|strawberry|berry|berries|fruit|fruits|dragon)\b/i, '0810'],
  [/\b(tomato|tomatoes)\b/i, '0702'],
  [/\b(onion|garlic|shallot)\b/i, '0703'],
  [/\b(cabbage|cauliflower|broccoli)\b/i, '0704'],
  [/\b(lettuce|spinach|keerai|palak|greens|leaf|leaves|coriander|mint|curry leaves)\b/i, '0705'],
  [/\b(carrot|beetroot|radish|turnip)\b/i, '0706'],
  [/\b(cucumber|gherkin)\b/i, '0707'],
  [/\b(beans|peas)\b/i, '0708'],
  [/\b(potato|potatoes)\b/i, '0701'],
  [/\b(brinjal|eggplant|capsicum|chilli|chili|pumpkin|okra|ladies finger|bhindi|gourd|drumstick|vegetable|vegetables)\b/i, '0709'],
  [/\b(sweet potato|yam|tapioca|cassava|ginger|turmeric)\b/i, '0714'],
  [/\b(rice|basmati)\b/i, '1006'],
  [/\b(wheat|atta|flour|maida|rava|sooji)\b/i, '1101'],
  [/\b(dal|dhal|lentil|chickpea|gram|pulse|pulses|rajma)\b/i, '0713'],
  [/\b(coconut|cashew|almond|nuts?|walnut|pistachio|raisin|dates)\b/i, '0801'],
  [/\b(oil|sunflower oil|groundnut oil)\b/i, '1512'],
  [/\b(sugar|jaggery)\b/i, '1701'],
  [/\b(salt)\b/i, '2501'],
  [/\b(spice|masala|pepper|cumin|cardamom|clove|cinnamon)\b/i, '0910'],
  [/\b(tea)\b/i, '0902'], [/\b(coffee)\b/i, '0901'],
  [/\b(biscuit|cookie|bread|bun|cake|rusk)\b/i, '1905'],
  [/\b(juice|drink|soda|water|beverage)\b/i, '2202'],
  [/\b(basket|hamper|gift)\b/i, '0811'],
];
const FALLBACK = '0709';
const valid = (h) => /^\d{4,8}$/.test(String(h || '').trim());
function guessHsn(name, category) {
  const text = `${name || ''} ${category || ''}`;
  for (const [re, code] of RULES) if (re.test(text)) return code;
  return FALLBACK;
}
module.exports = { guessHsn, valid };
