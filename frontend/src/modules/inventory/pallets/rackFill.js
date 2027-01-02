/** How full a rack is: "3 of 10", or only its pallets when it has no limit */
export const fillOf = (r) => (r.maxPallets ? `${r.pallets} of ${r.maxPallets}` : String(r.pallets));
export const isFull = (r) => !!r.maxPallets && r.pallets >= r.maxPallets;
