/**
 * Order modes (domain): how an order reaches the factory. A tenant starts with the standard list (the owner's list,
 * spelled as the current app has them) and may add, rename or deactivate modes like any other master; the list is
 * where a tenant starts, never the only modes there can be.
 */
export const STANDARD_ORDER_MODES: readonly string[] = ['Courier', 'EMail', 'Physical', 'Whatsapp'];
