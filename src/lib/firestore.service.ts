import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { ATTRIBUTION, type OrderStatus, type PaymentMethodKey, type ProductSummary, rarityRank } from './catalog';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import { makeReference } from './orders.server';
import type { PaymentInvoiceRecord, PaymentInvoiceStatus } from './payments.types';

export type UserProfileDoc = {
  id: string;
  uid: string;
  email: string;
  displayName: string;
  createdAt: string;
  updatedAt: string;
};

export type FirestoreProductDoc = ProductSummary & {
  created_at?: string;
  updated_at?: string;
};

export type OrderItemRecord = {
  id: string;
  orderId: string;
  userId: string;
  productId: string;
  name: string;
  type: string | null;
  image: string | null;
  unitPriceUsd: number;
  quantity: number;
  createdAt: string;
};

export type FulfillmentRecord = {
  id: string;
  orderId: string;
  userId: string;
  stage: string;
  note: string | null;
  deliveryInfo: string | null;
  simulated: boolean;
  createdBy: string | null;
  createdAt: string;
};

export type OrderRecord = {
  id: string;
  orderNumber: string;
  userId: string;
  email: string;
  status: OrderStatus;
  totalUsd: number;
  paymentMethod: PaymentMethodKey;
  paymentNetwork: string;
  cryptoAmount: string;
  paymentAddress: string;
  invoiceId: string | null;
  provider: string | null;
  providerPaymentId: string | null;
  txReference: string | null;
  paymentStatus: PaymentInvoiceStatus | 'refunded';
  isTest: boolean;
  expiresAt: string;
  transactionTimestamp: string | null;
  firstSeenAt: string | null;
  verifiedAt: string | null;
  confirmedAt: string | null;
  createdAt: string;
  updatedAt: string;
  items?: OrderItemRecord[];
  fulfillmentRecords?: FulfillmentRecord[];
};

export type ReviewRecord = {
  id: string;
  userId: string;
  orderId: string | null;
  productId: string | null;
  displayName: string;
  rating: number;
  body: string;
  verifiedPurchase: boolean;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  updatedAt: string;
};

export type SupportTicketRecord = {
  id: string;
  ticketNumber: string;
  userId: string;
  name: string;
  email: string;
  category: 'general' | 'order' | 'payment' | 'delivery' | 'other';
  orderNumber: string | null;
  subject: string;
  message: string;
  status: 'open' | 'in_progress' | 'resolved' | 'closed';
  adminReply: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ApiSyncLogRecord = {
  id: string;
  endpoint: string;
  outcome: 'updated' | 'not_modified' | 'rate_limited' | 'error';
  httpStatus: number | null;
  itemCount: number | null;
  message: string | null;
  durationMs: number;
  createdAt: string;
};

export type SyncStateRecord = {
  etag: string | null;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  shopDate: string | null;
  sourceUpdatedAt: string | null;
  itemCount: number | null;
  lastError: string | null;
  attributionUrl: string;
};

function tsToIso(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof val === 'object' && val !== null && 'toDate' in val && typeof (val as { toDate: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

function makeDocId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${makeReference('id').replace(/[^a-zA-Z0-9]/g, '').toLowerCase()}`;
}

export async function getAuthHeaders(): Promise<Record<string, string>> {
  const token = await auth.currentUser?.getIdToken().catch(() => null);
  return token ? { Authorization: `Bearer ${token}` } : {};
}

// ---------- Users & Admins ----------

export async function getUserProfile(uid: string): Promise<UserProfileDoc | null> {
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      id: snap.id,
      uid: String(d['uid'] ?? uid),
      email: String(d['email'] ?? ''),
      displayName: String(d['displayName'] ?? 'Customer'),
      createdAt: tsToIso(d['createdAt']),
      updatedAt: tsToIso(d['updatedAt']),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function ensureUserProfile(user: User, preferredDisplayName?: string): Promise<UserProfileDoc | null> {
  const existing = await getUserProfile(user.uid);
  if (existing) return existing;
  const path = `users/${user.uid}`;
  const email = (user.email ?? `${user.uid}@local.invalid`).slice(0, 200);
  const rawName = (preferredDisplayName || user.displayName || email.split('@')[0] || 'Customer').trim();
  const displayName = rawName.length >= 2 ? rawName.slice(0, 40) : 'Customer';
  try {
    await setDoc(doc(db, 'users', user.uid), {
      uid: user.uid,
      email,
      displayName,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return await getUserProfile(user.uid);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateOwnProfile(uid: string, displayName: string): Promise<void> {
  const clean = displayName.trim().slice(0, 40);
  if (clean.length < 2) throw new Error('Display name must be at least 2 characters.');
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      displayName: clean,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function checkAdminAccess(uid: string): Promise<boolean> {
  try {
    const snap = await getDoc(doc(db, 'admins', uid));
    return snap.exists();
  } catch {
    return false;
  }
}

// ---------- Products & Sync State ----------

function mapFirestoreProduct(id: string, d: Record<string, unknown>): FirestoreProductDoc {
  const overrideUsd = d['overridePriceUsd'] != null ? Number(d['overridePriceUsd']) : null;
  const baseUsd = d['usdPrice'] != null ? Number(d['usdPrice']) : null;
  const effectiveUsd = overrideUsd ?? baseUsd;
  return {
    id,
    source: String(d['source'] ?? 'manual'),
    name: String(d['name'] ?? ''),
    type: String(d['type'] ?? 'Other'),
    category: String(d['category'] ?? 'other'),
    rarity_name: d['rarityName'] ? String(d['rarityName']) : null,
    rarity_color: d['rarityColor'] ? String(d['rarityColor']) : null,
    rarity_rank: d['rarityRank'] != null ? Number(d['rarityRank']) : rarityRank(d['rarityName'] ? String(d['rarityName']) : null),
    price_amount: d['priceAmount'] != null ? Number(d['priceAmount']) : null,
    price_label: d['priceLabel'] ? String(d['priceLabel']) : null,
    price_currency: d['priceCurrency'] ? String(d['priceCurrency']) : null,
    override_price_usd: overrideUsd,
    usd_price: effectiveUsd,
    nitro_price_usd: d['nitroPriceUsd'] != null ? Number(d['nitroPriceUsd']) : null,
    image_card: d['imageCard'] ? String(d['imageCard']) : null,
    image_render: d['imageRender'] ? String(d['imageRender']) : null,
    badge: d['badge'] ? String(d['badge']) : null,
    section_title: d['sectionTitle'] ? String(d['sectionTitle']) : null,
    available_until: d['availableUntil'] ? String(d['availableUntil']) : null,
    until_label: d['untilLabel'] ? String(d['untilLabel']) : null,
    sold_out: Boolean(d['soldOut']),
    upcoming: Boolean(d['upcoming']),
    in_current_shop: Boolean(d['inCurrentShop']),
    hidden: Boolean(d['hidden']),
    stock: d['stock'] != null ? Number(d['stock']) : null,
    description: d['description'] ? String(d['description']) : null,
    contents: Array.isArray(d['contents']) ? d['contents'].map(String) : [],
    position: d['position'] != null ? Number(d['position']) : 0,
    first_seen_at: d['firstSeenAt'] ? String(d['firstSeenAt']) : null,
    updated_at: tsToIso(d['updatedAt']),
  };
}

export async function listVisibleFirestoreProducts(): Promise<FirestoreProductDoc[]> {
  try {
    const q = query(collection(db, 'products'), where('hidden', '==', false), limit(2000));
    const snap = await getDocs(q);
    return snap.docs.map((d) => mapFirestoreProduct(d.id, d.data()));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'products');
  }
}

export async function listAllFirestoreProductsAdmin(): Promise<FirestoreProductDoc[]> {
  try {
    const q = query(collection(db, 'products'), limit(2000));
    const snap = await getDocs(q);
    return snap.docs.map((d) => mapFirestoreProduct(d.id, d.data()));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'products');
  }
}

export async function saveProductAdmin(input: {
  id: string | null;
  source?: string;
  name: string;
  type: string;
  category: string;
  rarityName: string;
  rarityColor: string;
  priceUsd: number | null;
  imageUrl: string;
  description: string;
  hidden: boolean;
  stock: number | null;
  apiItemBase?: ProductSummary | null;
}): Promise<void> {
  const id = input.id ? input.id : makeReference('manual').toLowerCase();
  const path = `products/${id}`;
  const isManual = !input.id || input.source === 'manual';

  try {
    const existingSnap = input.id ? await getDoc(doc(db, 'products', id)) : null;
    if (existingSnap?.exists()) {
      const existing = existingSnap.data();
      const existingSource = String(existing['source'] ?? 'manual');
      const payload: Record<string, unknown> = {
        ...existing,
        id,
        overridePriceUsd: input.priceUsd,
        usdPrice: input.priceUsd ?? (existing['priceCurrency'] === 'USD' && existing['priceAmount'] != null ? Number(existing['priceAmount']) : existing['usdPrice'] ?? null),
        description: input.description.trim() ? input.description.trim().slice(0, 2000) : null,
        hidden: input.hidden,
        stock: input.stock,
        updatedAt: serverTimestamp(),
      };
      if (existingSource === 'manual') {
        payload['name'] = input.name.trim().slice(0, 120);
        payload['type'] = input.type.trim().slice(0, 60);
        payload['category'] = input.category;
        payload['rarityName'] = input.rarityName.trim() || null;
        payload['rarityColor'] = input.rarityColor.trim() || null;
        payload['rarityRank'] = rarityRank(input.rarityName.trim());
        payload['imageCard'] = input.imageUrl.trim() || null;
      }
      await setDoc(doc(db, 'products', id), payload);
      return;
    }

    if (!isManual && input.apiItemBase) {
      const base = input.apiItemBase;
      await setDoc(doc(db, 'products', id), {
        id,
        source: 'api',
        name: base.name.slice(0, 120),
        type: base.type.slice(0, 60),
        category: base.category,
        rarityName: base.rarity_name ?? null,
        rarityColor: base.rarity_color ?? null,
        rarityRank: base.rarity_rank ?? rarityRank(base.rarity_name),
        priceAmount: base.price_amount ?? null,
        priceLabel: base.price_label ?? null,
        priceCurrency: base.price_currency ?? null,
        overridePriceUsd: input.priceUsd,
        usdPrice: input.priceUsd ?? base.usd_price ?? null,
        nitroPriceUsd: base.nitro_price_usd ?? null,
        imageCard: base.image_card ?? null,
        imageRender: base.image_render ?? null,
        badge: base.badge ?? null,
        sectionTitle: base.section_title ?? null,
        availableUntil: base.available_until ?? null,
        untilLabel: base.until_label ?? null,
        soldOut: base.sold_out,
        upcoming: base.upcoming,
        inCurrentShop: base.in_current_shop,
        contents: (base.contents ?? []).slice(0, 50),
        description: input.description.trim() ? input.description.trim().slice(0, 2000) : null,
        hidden: input.hidden,
        stock: input.stock,
        position: base.position ?? 0,
        firstSeenAt: base.first_seen_at ?? new Date().toISOString(),
        lastSeenAt: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      });
      return;
    }

    await setDoc(doc(db, 'products', id), {
      id,
      source: 'manual',
      name: input.name.trim().slice(0, 120),
      type: input.type.trim().slice(0, 60),
      category: input.category,
      rarityName: input.rarityName.trim() || null,
      rarityColor: input.rarityColor.trim() || null,
      rarityRank: rarityRank(input.rarityName.trim()),
      overridePriceUsd: input.priceUsd,
      usdPrice: input.priceUsd,
      imageCard: input.imageUrl.trim() || null,
      description: input.description.trim() ? input.description.trim().slice(0, 2000) : null,
      hidden: input.hidden,
      stock: input.stock,
      soldOut: false,
      upcoming: false,
      inCurrentShop: true,
      position: -1,
      firstSeenAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteManualProductAdmin(id: string): Promise<void> {
  const path = `products/${id}`;
  try {
    await deleteDoc(doc(db, 'products', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function syncCatalogueToFirestoreAdmin(
  items: ProductSummary[],
  syncInfo: {
    etag: string | null;
    lastCheckedAt: string | null;
    lastSuccessAt: string | null;
    shopDate: string | null;
    sourceUpdatedAt: string | null;
    itemCount: number | null;
    lastError: string | null;
    attributionUrl: string;
  },
  logEntry: {
    endpoint: string;
    outcome: 'updated' | 'not_modified' | 'rate_limited' | 'error';
    httpStatus?: number;
    itemCount?: number;
    message?: string;
    durationMs: number;
  } | null,
): Promise<void> {
  try {
    const existingSnap = await getDocs(query(collection(db, 'products'), where('source', '==', 'api'), limit(2000)));
    const existingById = new Map(existingSnap.docs.map((d) => [d.id, d.data()]));

    const chunks: ProductSummary[][] = [];
    const subset = items.slice(0, 1800);
    for (let i = 0; i < subset.length; i += 350) {
      chunks.push(subset.slice(i, i + 350));
    }

    for (const chunk of chunks) {
      const batch = writeBatch(db);
      for (const item of chunk) {
        const prev = existingById.get(item.id);
        const overridePriceUsd = prev?.['overridePriceUsd'] != null ? Number(prev['overridePriceUsd']) : null;
        batch.set(doc(db, 'products', item.id), {
          id: item.id,
          source: 'api',
          name: item.name.slice(0, 120),
          type: item.type.slice(0, 60),
          category: item.category,
          rarityName: item.rarity_name ?? null,
          rarityColor: item.rarity_color ?? null,
          rarityRank: item.rarity_rank ?? rarityRank(item.rarity_name),
          priceAmount: item.price_amount ?? null,
          priceLabel: item.price_label ?? null,
          priceCurrency: item.price_currency ?? null,
          overridePriceUsd,
          usdPrice: overridePriceUsd ?? item.usd_price ?? null,
          nitroPriceUsd: item.nitro_price_usd ?? null,
          imageCard: item.image_card ?? null,
          imageRender: item.image_render ?? null,
          badge: item.badge ?? null,
          sectionTitle: item.section_title ?? null,
          availableUntil: item.available_until ?? null,
          untilLabel: item.until_label ?? null,
          soldOut: item.sold_out,
          upcoming: item.upcoming,
          inCurrentShop: item.in_current_shop,
          hidden: prev ? Boolean(prev['hidden']) : false,
          stock: prev?.['stock'] != null ? Number(prev['stock']) : null,
          description: prev?.['description'] ? String(prev['description']) : null,
          contents: (item.contents ?? []).slice(0, 50),
          position: item.position ?? 0,
          firstSeenAt: prev?.['firstSeenAt'] ? String(prev['firstSeenAt']) : item.first_seen_at ?? new Date().toISOString(),
          lastSeenAt: new Date().toISOString(),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }

    await setDoc(doc(db, 'syncState', 'discord-shop'), {
      etag: syncInfo.etag ?? null,
      lastCheckedAt: syncInfo.lastCheckedAt ?? null,
      lastSuccessAt: syncInfo.lastSuccessAt ?? null,
      shopDate: syncInfo.shopDate ?? null,
      sourceUpdatedAt: syncInfo.sourceUpdatedAt ?? null,
      itemCount: syncInfo.itemCount ?? items.length,
      lastError: syncInfo.lastError ?? null,
      attributionUrl: syncInfo.attributionUrl || ATTRIBUTION.url,
    });

    if (logEntry) {
      const logId = makeDocId('sync');
      await setDoc(doc(db, 'apiSyncLogs', logId), {
        endpoint: logEntry.endpoint.slice(0, 200),
        outcome: logEntry.outcome,
        httpStatus: logEntry.httpStatus ?? null,
        itemCount: logEntry.itemCount ?? null,
        message: logEntry.message ? logEntry.message.slice(0, 500) : null,
        durationMs: Math.max(0, Math.round(logEntry.durationMs)),
        createdAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'products');
  }
}

export async function getSyncStateDoc(): Promise<SyncStateRecord | null> {
  try {
    const snap = await getDoc(doc(db, 'syncState', 'discord-shop'));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      etag: d['etag'] ? String(d['etag']) : null,
      lastCheckedAt: d['lastCheckedAt'] ? String(d['lastCheckedAt']) : null,
      lastSuccessAt: d['lastSuccessAt'] ? String(d['lastSuccessAt']) : null,
      shopDate: d['shopDate'] ? String(d['shopDate']) : null,
      sourceUpdatedAt: d['sourceUpdatedAt'] ? String(d['sourceUpdatedAt']) : null,
      itemCount: d['itemCount'] != null ? Number(d['itemCount']) : null,
      lastError: d['lastError'] ? String(d['lastError']) : null,
      attributionUrl: String(d['attributionUrl'] ?? ATTRIBUTION.url),
    };
  } catch {
    return null;
  }
}

// ---------- Orders, Order Items & Fulfillment ----------

function mapOrderDoc(id: string, d: Record<string, unknown>): OrderRecord {
  return {
    id,
    orderNumber: String(d['orderNumber'] ?? ''),
    userId: String(d['userId'] ?? ''),
    email: String(d['email'] ?? ''),
    status: String(d['status'] ?? 'order_received') as OrderStatus,
    totalUsd: Number(d['totalUsd'] ?? 0),
    paymentMethod: String(d['paymentMethod'] ?? 'USDT') as PaymentMethodKey,
    paymentNetwork: String(d['paymentNetwork'] ?? ''),
    cryptoAmount: String(d['cryptoAmount'] ?? ''),
    paymentAddress: String(d['paymentAddress'] ?? ''),
    invoiceId: d['invoiceId'] ? String(d['invoiceId']) : null,
    provider: d['provider'] ? String(d['provider']) : null,
    providerPaymentId: d['providerPaymentId'] ? String(d['providerPaymentId']) : null,
    txReference: d['txReference'] ? String(d['txReference']) : null,
    paymentStatus: (d['paymentStatus'] ?? 'pending') as OrderRecord['paymentStatus'],
    isTest: Boolean(d['isTest']),
    expiresAt: String(d['expiresAt'] ?? ''),
    transactionTimestamp: d['transactionTimestamp'] ? String(d['transactionTimestamp']) : null,
    firstSeenAt: d['firstSeenAt'] ? String(d['firstSeenAt']) : null,
    verifiedAt: d['verifiedAt'] ? String(d['verifiedAt']) : null,
    confirmedAt: d['confirmedAt'] ? String(d['confirmedAt']) : null,
    createdAt: tsToIso(d['createdAt']),
    updatedAt: tsToIso(d['updatedAt']),
  };
}

export async function createOrderInFirestore(input: {
  userId: string;
  email: string;
  orderNumber: string;
  totalUsd: number;
  lines: { product_id: string; name: string; type: string | null; image: string | null; unit_price_usd: number; quantity: number }[];
  invoice: PaymentInvoiceRecord;
}): Promise<string> {
  const orderId = makeDocId('ord');
  try {
    await setDoc(doc(db, 'orders', orderId), {
      orderNumber: input.orderNumber,
      userId: input.userId,
      email: input.email.trim().slice(0, 200),
      status: 'order_received',
      totalUsd: input.totalUsd,
      paymentMethod: input.invoice.currency,
      paymentNetwork: input.invoice.network,
      cryptoAmount: input.invoice.expectedAmount,
      paymentAddress: input.invoice.payAddress,
      invoiceId: input.invoice.invoiceId,
      provider: input.invoice.provider,
      providerPaymentId: input.invoice.providerPaymentId,
      txReference: null,
      paymentStatus: 'pending',
      isTest: Boolean(input.invoice.isTest || input.invoice.provider === 'sandbox_test'),
      expiresAt: input.invoice.expiresAt,
      transactionTimestamp: null,
      firstSeenAt: null,
      verifiedAt: null,
      confirmedAt: null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const batch = writeBatch(db);
    for (const line of input.lines) {
      const itemId = makeDocId('oi');
      batch.set(doc(db, 'orderItems', itemId), {
        orderId,
        userId: input.userId,
        productId: line.product_id,
        name: line.name.slice(0, 120),
        type: line.type ? line.type.slice(0, 60) : null,
        image: line.image ? line.image.slice(0, 500) : null,
        unitPriceUsd: line.unit_price_usd,
        quantity: line.quantity,
        createdAt: serverTimestamp(),
      });
    }
    const recId = makeDocId('ful');
    batch.set(doc(db, 'fulfillmentRecords', recId), {
      orderId,
      userId: input.userId,
      stage: 'order_received',
      note: `Order placed. Invoice ${input.invoice.invoiceId} (${input.invoice.currency}) awaiting deposit.`,
      simulated: false,
      createdAt: serverTimestamp(),
    });
    await batch.commit();
    return orderId;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `orders/${orderId}`);
  }
}

export async function getOrderById(orderId: string): Promise<OrderRecord | null> {
  try {
    const snap = await getDoc(doc(db, 'orders', orderId));
    if (!snap.exists()) return null;
    const order = mapOrderDoc(snap.id, snap.data());

    const [itemsSnap, recSnap] = await Promise.all([
      getDocs(query(collection(db, 'orderItems'), where('orderId', '==', orderId), limit(50))),
      getDocs(query(collection(db, 'fulfillmentRecords'), where('orderId', '==', orderId), limit(50))),
    ]);

    order.items = itemsSnap.docs.map((d) => {
      const r = d.data();
      return {
        id: d.id,
        orderId: String(r['orderId']),
        userId: String(r['userId']),
        productId: String(r['productId']),
        name: String(r['name']),
        type: r['type'] ? String(r['type']) : null,
        image: r['image'] ? String(r['image']) : null,
        unitPriceUsd: Number(r['unitPriceUsd'] ?? 0),
        quantity: Number(r['quantity'] ?? 1),
        createdAt: tsToIso(r['createdAt']),
      };
    });

    order.fulfillmentRecords = recSnap.docs
      .map((d) => {
        const r = d.data();
        return {
          id: d.id,
          orderId: String(r['orderId']),
          userId: String(r['userId']),
          stage: String(r['stage']),
          note: r['note'] ? String(r['note']) : null,
          deliveryInfo: r['deliveryInfo'] ? String(r['deliveryInfo']) : null,
          simulated: Boolean(r['simulated']),
          createdBy: r['createdBy'] ? String(r['createdBy']) : null,
          createdAt: tsToIso(r['createdAt']),
        };
      })
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    return order;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `orders/${orderId}`);
  }
}

export async function getMyOrdersFromFirestore(uid: string): Promise<OrderRecord[]> {
  try {
    const snap = await getDocs(
      query(collection(db, 'orders'), where('userId', '==', uid), orderBy('createdAt', 'desc'), limit(100)),
    );
    const orders = snap.docs.map((d) => mapOrderDoc(d.id, d.data()));
    const itemsSnap = await getDocs(query(collection(db, 'orderItems'), where('userId', '==', uid), limit(500)));
    const itemsByOrder = new Map<string, OrderItemRecord[]>();
    for (const d of itemsSnap.docs) {
      const r = d.data();
      const item: OrderItemRecord = {
        id: d.id,
        orderId: String(r['orderId']),
        userId: String(r['userId']),
        productId: String(r['productId']),
        name: String(r['name']),
        type: r['type'] ? String(r['type']) : null,
        image: r['image'] ? String(r['image']) : null,
        unitPriceUsd: Number(r['unitPriceUsd'] ?? 0),
        quantity: Number(r['quantity'] ?? 1),
        createdAt: tsToIso(r['createdAt']),
      };
      const arr = itemsByOrder.get(item.orderId) ?? [];
      arr.push(item);
      itemsByOrder.set(item.orderId, arr);
    }
    for (const o of orders) {
      o.items = itemsByOrder.get(o.id) ?? [];
    }
    return orders;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'orders');
  }
}

export async function submitOrderTxReference(orderId: string, reference: string): Promise<void> {
  const clean = reference.trim().slice(0, 200);
  if (clean.length < 6) throw new Error('Transaction reference must be at least 6 characters.');
  try {
    await updateDoc(doc(db, 'orders', orderId), {
      txReference: clean,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `orders/${orderId}`);
  }
}

// ---------- Reviews ----------

function mapReviewDoc(id: string, d: Record<string, unknown>): ReviewRecord {
  return {
    id,
    userId: String(d['userId'] ?? ''),
    orderId: d['orderId'] ? String(d['orderId']) : null,
    productId: d['productId'] ? String(d['productId']) : null,
    displayName: String(d['displayName'] ?? 'Customer'),
    rating: Number(d['rating'] ?? 5),
    body: String(d['body'] ?? ''),
    verifiedPurchase: Boolean(d['verifiedPurchase']),
    status: (d['status'] ?? 'pending') as ReviewRecord['status'],
    createdAt: tsToIso(d['createdAt']),
    updatedAt: tsToIso(d['updatedAt']),
  };
}

export async function getApprovedReviews(max = 50): Promise<ReviewRecord[]> {
  try {
    const q = query(
      collection(db, 'reviews'),
      where('status', '==', 'approved'),
      orderBy('createdAt', 'desc'),
      limit(max),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => mapReviewDoc(d.id, d.data()));
  } catch {
    return [];
  }
}

export async function getMyReviewsFromFirestore(uid: string): Promise<ReviewRecord[]> {
  try {
    const q = query(
      collection(db, 'reviews'),
      where('userId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(50),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => mapReviewDoc(d.id, d.data()));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'reviews');
  }
}

export async function submitCustomerReview(input: {
  userId: string;
  displayName: string;
  rating: number;
  body: string;
  orderId: string | null;
  productId?: string | null;
}): Promise<void> {
  const id = makeDocId('rev');
  let verified = false;
  if (input.orderId) {
    const order = await getOrderById(input.orderId);
    if (!order || order.userId !== input.userId) {
      throw new Error("That order wasn't found on your account.");
    }
    verified = order.paymentStatus === 'confirmed' && !order.isTest;
  }
  try {
    await setDoc(doc(db, 'reviews', id), {
      userId: input.userId,
      orderId: input.orderId || null,
      productId: input.productId || null,
      displayName: input.displayName.trim().slice(0, 40) || 'Customer',
      rating: Math.max(1, Math.min(5, Math.round(input.rating))),
      body: input.body.trim().slice(0, 1000),
      verifiedPurchase: verified,
      status: 'pending',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `reviews/${id}`);
  }
}

// ---------- Support Tickets ----------

function mapTicketDoc(id: string, d: Record<string, unknown>): SupportTicketRecord {
  return {
    id,
    ticketNumber: String(d['ticketNumber'] ?? ''),
    userId: String(d['userId'] ?? ''),
    name: String(d['name'] ?? ''),
    email: String(d['email'] ?? ''),
    category: (d['category'] ?? 'general') as SupportTicketRecord['category'],
    orderNumber: d['orderNumber'] ? String(d['orderNumber']) : null,
    subject: String(d['subject'] ?? ''),
    message: String(d['message'] ?? ''),
    status: (d['status'] ?? 'open') as SupportTicketRecord['status'],
    adminReply: d['adminReply'] ? String(d['adminReply']) : null,
    createdAt: tsToIso(d['createdAt']),
    updatedAt: tsToIso(d['updatedAt']),
  };
}

export async function createSupportTicket(input: {
  userId: string;
  name: string;
  email: string;
  category: SupportTicketRecord['category'];
  orderNumber: string;
  subject: string;
  message: string;
}): Promise<string> {
  const id = makeDocId('tkt');
  const ticketNumber = makeReference('TKT');
  try {
    await setDoc(doc(db, 'supportTickets', id), {
      ticketNumber,
      userId: input.userId,
      name: input.name.trim().slice(0, 80),
      email: input.email.trim().toLowerCase().slice(0, 200),
      category: input.category,
      orderNumber: input.orderNumber.trim() ? input.orderNumber.trim().slice(0, 40) : null,
      subject: input.subject.trim().slice(0, 140),
      message: input.message.trim().slice(0, 3000),
      status: 'open',
      adminReply: null,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return ticketNumber;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `supportTickets/${id}`);
  }
}

export async function getMyTicketsFromFirestore(uid: string): Promise<SupportTicketRecord[]> {
  try {
    const q = query(
      collection(db, 'supportTickets'),
      where('userId', '==', uid),
      orderBy('createdAt', 'desc'),
      limit(100),
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => mapTicketDoc(d.id, d.data()));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'supportTickets');
  }
}

export async function trackOwnTicket(uid: string, ticketNumber: string, email: string): Promise<SupportTicketRecord | null> {
  const mine = await getMyTicketsFromFirestore(uid);
  const targetNum = ticketNumber.trim().toUpperCase();
  const targetEmail = email.trim().toLowerCase();
  return mine.find((t) => t.ticketNumber.toUpperCase() === targetNum && t.email.toLowerCase() === targetEmail) ?? null;
}

// ---------- Admin Data Operations ----------

export async function listOrdersAdmin(statusFilter = ''): Promise<OrderRecord[]> {
  try {
    const q = query(collection(db, 'orders'), orderBy('createdAt', 'desc'), limit(200));
    const [ordersSnap, itemsSnap, recSnap] = await Promise.all([
      getDocs(q),
      getDocs(query(collection(db, 'orderItems'), limit(1000))),
      getDocs(query(collection(db, 'fulfillmentRecords'), limit(1000))),
    ]);

    const itemsByOrder = new Map<string, OrderItemRecord[]>();
    for (const d of itemsSnap.docs) {
      const r = d.data();
      const item: OrderItemRecord = {
        id: d.id,
        orderId: String(r['orderId']),
        userId: String(r['userId']),
        productId: String(r['productId']),
        name: String(r['name']),
        type: r['type'] ? String(r['type']) : null,
        image: r['image'] ? String(r['image']) : null,
        unitPriceUsd: Number(r['unitPriceUsd'] ?? 0),
        quantity: Number(r['quantity'] ?? 1),
        createdAt: tsToIso(r['createdAt']),
      };
      const arr = itemsByOrder.get(item.orderId) ?? [];
      arr.push(item);
      itemsByOrder.set(item.orderId, arr);
    }

    const recByOrder = new Map<string, FulfillmentRecord[]>();
    for (const d of recSnap.docs) {
      const r = d.data();
      const rec: FulfillmentRecord = {
        id: d.id,
        orderId: String(r['orderId']),
        userId: String(r['userId']),
        stage: String(r['stage']),
        note: r['note'] ? String(r['note']) : null,
        deliveryInfo: r['deliveryInfo'] ? String(r['deliveryInfo']) : null,
        simulated: Boolean(r['simulated']),
        createdBy: r['createdBy'] ? String(r['createdBy']) : null,
        createdAt: tsToIso(r['createdAt']),
      };
      const arr = recByOrder.get(rec.orderId) ?? [];
      arr.push(rec);
      recByOrder.set(rec.orderId, arr);
    }

    let list = ordersSnap.docs.map((d) => {
      const o = mapOrderDoc(d.id, d.data());
      o.items = itemsByOrder.get(o.id) ?? [];
      o.fulfillmentRecords = (recByOrder.get(o.id) ?? []).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      return o;
    });

    if (statusFilter === 'queue') {
      list = list.filter((o) => o.status === 'awaiting_fulfillment' || o.status === 'processing');
    } else if (statusFilter) {
      list = list.filter((o) => o.status === statusFilter);
    }
    return list;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'orders');
  }
}

export async function updateOrderAdmin(input: {
  orderId: string;
  userId: string;
  adminUid: string;
  status: OrderStatus;
  note: string;
  deliveryInfo: string;
  currentPaymentStatus: OrderRecord['paymentStatus'];
  syncedInvoice?: PaymentInvoiceRecord | null;
}): Promise<void> {
  try {
    const orderPatch: Record<string, unknown> = {
      status: input.status,
      updatedAt: serverTimestamp(),
    };
    if (input.syncedInvoice) {
      orderPatch['paymentStatus'] = input.syncedInvoice.status;
      orderPatch['txReference'] = input.syncedInvoice.txId ?? null;
      orderPatch['transactionTimestamp'] = input.syncedInvoice.transactionTimestamp ?? null;
      orderPatch['firstSeenAt'] = input.syncedInvoice.firstSeenAt ?? null;
      orderPatch['verifiedAt'] = input.syncedInvoice.verifiedAt ?? null;
      orderPatch['confirmedAt'] = input.syncedInvoice.confirmedAt ?? null;
    } else if (input.status === 'payment_confirmed' && input.currentPaymentStatus === 'pending') {
      orderPatch['paymentStatus'] = 'confirmed';
      orderPatch['confirmedAt'] = new Date().toISOString();
    } else if (input.status === 'failed_refunded') {
      orderPatch['paymentStatus'] = input.currentPaymentStatus === 'confirmed' ? 'refunded' : 'expired';
    }
    await updateDoc(doc(db, 'orders', input.orderId), orderPatch);
    await setDoc(doc(db, 'fulfillmentRecords', makeDocId('ful')), {
      orderId: input.orderId,
      userId: input.userId,
      stage: input.status,
      note: input.note.trim() ? input.note.trim().slice(0, 500) : null,
      deliveryInfo: input.deliveryInfo.trim() ? input.deliveryInfo.trim().slice(0, 1000) : null,
      simulated: false,
      createdBy: input.adminUid,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `orders/${input.orderId}`);
  }
}

export async function listReviewsAdmin(): Promise<ReviewRecord[]> {
  try {
    const snap = await getDocs(query(collection(db, 'reviews'), orderBy('createdAt', 'desc'), limit(200)));
    return snap.docs.map((d) => mapReviewDoc(d.id, d.data()));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'reviews');
  }
}

export async function moderateReviewAdmin(id: string, action: 'approved' | 'rejected' | 'pending' | 'delete'): Promise<void> {
  try {
    if (action === 'delete') {
      await deleteDoc(doc(db, 'reviews', id));
    } else {
      await updateDoc(doc(db, 'reviews', id), {
        status: action,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `reviews/${id}`);
  }
}

export async function listTicketsAdmin(): Promise<SupportTicketRecord[]> {
  try {
    const snap = await getDocs(query(collection(db, 'supportTickets'), orderBy('createdAt', 'desc'), limit(200)));
    return snap.docs.map((d) => mapTicketDoc(d.id, d.data()));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'supportTickets');
  }
}

export async function updateTicketAdmin(id: string, status: SupportTicketRecord['status'], reply: string): Promise<void> {
  try {
    await updateDoc(doc(db, 'supportTickets', id), {
      status,
      adminReply: reply.trim() ? reply.trim().slice(0, 3000) : null,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `supportTickets/${id}`);
  }
}

export async function listCustomersAdmin(): Promise<
  { id: string; email: string; displayName: string; createdAt: string; isAdmin: boolean; orders: number; spent: number }[]
> {
  try {
    const [usersSnap, ordersSnap, adminsSnap] = await Promise.all([
      getDocs(query(collection(db, 'users'), orderBy('createdAt', 'desc'), limit(500))),
      getDocs(query(collection(db, 'orders'), limit(1000))),
      getDocs(query(collection(db, 'admins'), limit(100))),
    ]);
    const adminIds = new Set(adminsSnap.docs.map((d) => d.id));
    const orders = ordersSnap.docs.map((d) => mapOrderDoc(d.id, d.data()));
    return usersSnap.docs.map((d) => {
      const u = d.data();
      const mine = orders.filter((o) => o.userId === d.id);
      const spent =
        Math.round(
          mine
            .filter((o) => o.status !== 'failed_refunded' && o.status !== 'order_received')
            .reduce((s, o) => s + o.totalUsd, 0) * 100,
        ) / 100;
      const email = String(u['email'] ?? '');
      return {
        id: d.id,
        email,
        displayName: String(u['displayName'] ?? 'Customer'),
        createdAt: tsToIso(u['createdAt']),
        isAdmin: adminIds.has(d.id) || email.toLowerCase() === 'rrxoaky@gmail.com',
        orders: mine.length,
        spent,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'users');
  }
}

export async function listSyncLogsAdmin(): Promise<ApiSyncLogRecord[]> {
  try {
    const snap = await getDocs(query(collection(db, 'apiSyncLogs'), orderBy('createdAt', 'desc'), limit(25)));
    return snap.docs.map((d) => {
      const r = d.data();
      return {
        id: d.id,
        endpoint: String(r['endpoint'] ?? '/shop/discord'),
        outcome: (r['outcome'] ?? 'updated') as ApiSyncLogRecord['outcome'],
        httpStatus: r['httpStatus'] != null ? Number(r['httpStatus']) : null,
        itemCount: r['itemCount'] != null ? Number(r['itemCount']) : null,
        message: r['message'] ? String(r['message']) : null,
        durationMs: Number(r['durationMs'] ?? 0),
        createdAt: tsToIso(r['createdAt']),
      };
    });
  } catch {
    return [];
  }
}
