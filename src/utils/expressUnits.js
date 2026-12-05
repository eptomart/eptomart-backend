// One list of selling units for Express. Add a unit here and it works in the model, owner/admin forms and bulk upload.
const UNITS = ['kg', 'gram', 'litre', 'ml', 'piece', 'dozen', 'bunch', 'string', 'box', 'pack', 'bag', 'crate', 'tray', 'bottle', 'leaf'];
const WEIGHT_UNITS = ['kg', 'gram', 'litre'];            // sold by a measured (decimal) quantity
const ALIASES = {
  g: 'gram', gm: 'gram', gms: 'gram', grams: 'gram', kgs: 'kg', kilo: 'kg', kilos: 'kg', l: 'litre', ltr: 'litre', liter: 'litre', litres: 'litre', liters: 'litre',
  pcs: 'piece', pc: 'piece', pieces: 'piece', nos: 'piece', no: 'piece', doz: 'dozen', bunches: 'bunch', strings: 'string', mala: 'string', boxes: 'box',
  packet: 'pack', packets: 'pack', pkt: 'pack', packs: 'pack', bags: 'bag', crates: 'crate', trays: 'tray', bottles: 'bottle', btl: 'bottle', leaves: 'leaf',
};
const normalize = (u) => { const t = String(u || '').trim().toLowerCase().replace(/\.$/, ''); return UNITS.includes(t) ? t : (ALIASES[t] || ''); };
const isWeight = (u) => WEIGHT_UNITS.includes(u);
module.exports = { UNITS, WEIGHT_UNITS, ALIASES, normalize, isWeight };
