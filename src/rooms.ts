// Game rooms ("stake rooms"): each room has its own card price and its own
// waiting/active round. The admin edits the list in the Admin Panel; the list
// is stored as JSON in Settings.rooms.

export type GameRoom = {
  id: string;
  name: string;
  price: number;
};

const DEFAULT_PRICES = [10, 20, 30];

export function defaultRooms(cardPrice = 10): GameRoom[] {
  const prices = [...DEFAULT_PRICES];
  const price = Number(cardPrice);
  if (Number.isFinite(price) && price > 0 && !prices.includes(price)) {
    prices.unshift(Math.round(price * 100) / 100);
  }
  return prices.map((value) => ({
    id: `room-${String(value).replace('.', '_')}`,
    name: `${value} Br Room`,
    price: value
  }));
}

export function sanitizeRoom(raw: any, index: number): GameRoom | null {
  if (!raw || typeof raw !== 'object') return null;
  const price = Number(raw.price);
  if (!Number.isFinite(price) || price <= 0 || price > 1_000_000) return null;
  const roundedPrice = Math.round(price * 100) / 100;
  const name = String(raw.name ?? '').trim().slice(0, 32) || `${roundedPrice} Br Room`;
  const rawId = String(raw.id ?? '').trim().toLowerCase();
  const id = /^[a-z0-9_-]{1,40}$/.test(rawId) ? rawId : `room-${index + 1}`;
  return { id, name, price: roundedPrice };
}

export function normalizeRooms(raw: any, cardPrice = 10): GameRoom[] {
  let list: any[] = [];
  if (Array.isArray(raw)) list = raw;
  else if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      // Ignore bad JSON and use the default rooms.
    }
  }

  const seenIds = new Set<string>();
  const rooms: GameRoom[] = [];
  list.forEach((item, index) => {
    const room = sanitizeRoom(item, index);
    if (!room) return;
    if (seenIds.has(room.id)) room.id = `${room.id}-${index + 1}`;
    seenIds.add(room.id);
    rooms.push(room);
  });

  if (rooms.length === 0) return defaultRooms(cardPrice);
  return rooms.slice(0, 12);
}

// Read the rooms from a Settings row. Falls back to the default rooms when the
// admin has not saved a room list yet.
export function roomsOf(settings: any): GameRoom[] {
  return normalizeRooms(settings?.rooms, Number(settings?.cardPrice ?? 10));
}
