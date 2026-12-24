import crypto from 'crypto';
import Razorpay from 'razorpay';

export interface RazorpayOrderRequest {
  amount: number; // integer paise, minimum 100
  currency?: string;
  receipt?: string;
  notes?: Record<string, string>;
}

export interface RazorpayOrderResponse {
  order_id: string;
  amount: number;
  currency: string;
}

export class RazorpayConfigError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 500) {
    super(message);
    this.statusCode = statusCode;
  }
}

export function getRazorpayCredentials(): {
  keyId: string | null;
  keySecret: string | null;
  webhookSecret: string | null;
  mode: 'SANDBOX' | 'LIVE' | 'UNCONFIGURED';
  liveApproved: boolean;
  canCreateOrders: boolean;
} {
  const keyId = process.env.RAZORPAY_KEY_ID?.trim() || null;
  const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim() || null;
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim() || null;
  const liveApproved = process.env.IC27_ALLOW_LIVE_PAYMENTS === 'true';

  if (!keyId || !keySecret) {
    return {
      keyId: null,
      keySecret: null,
      webhookSecret,
      mode: 'UNCONFIGURED',
      liveApproved,
      canCreateOrders: false,
    };
  }

  const isTest = keyId.startsWith('rzp_test_');
  const isLive = keyId.startsWith('rzp_live_');

  // Reject all unrecognized Key ID prefixes — never default unknown values to LIVE
  if (!isTest && !isLive) {
    return {
      keyId: null,
      keySecret: null,
      webhookSecret,
      mode: 'UNCONFIGURED',
      liveApproved: false,
      canCreateOrders: false,
    };
  }

  if (isLive && !liveApproved) {
    return {
      keyId,
      keySecret,
      webhookSecret,
      mode: 'LIVE',
      liveApproved: false,
      canCreateOrders: false,
    };
  }

  return {
    keyId,
    keySecret,
    webhookSecret,
    mode: isTest ? 'SANDBOX' : 'LIVE',
    liveApproved,
    canCreateOrders: true,
  };
}

let cachedClient: { keyId: string; keySecret: string; client: Razorpay } | null = null;

export function getRazorpayClient(): Razorpay {
  const creds = getRazorpayCredentials();
  if (!creds.keyId || !creds.keySecret) {
    throw new RazorpayConfigError(
      'Razorpay credentials are missing or RAZORPAY_KEY_ID has an unrecognized prefix (expected rzp_test_ or rzp_live_).',
      401
    );
  }
  if (!creds.canCreateOrders) {
    throw new RazorpayConfigError(
      'Live Razorpay payments require explicit approval via IC27_ALLOW_LIVE_PAYMENTS=true.',
      403
    );
  }

  if (
    cachedClient &&
    cachedClient.keyId === creds.keyId &&
    cachedClient.keySecret === creds.keySecret
  ) {
    return cachedClient.client;
  }

  const client = new Razorpay({
    key_id: creds.keyId,
    key_secret: creds.keySecret,
  });
  cachedClient = { keyId: creds.keyId, keySecret: creds.keySecret, client };
  return client;
}

export async function createRazorpayOrder(
  input: RazorpayOrderRequest
): Promise<RazorpayOrderResponse> {
  const amount = Number(input.amount);
  if (!Number.isInteger(amount) || amount < 100) {
    throw new RazorpayConfigError('Amount must be an integer of at least 100 paise (INR 1.00).', 400);
  }

  const currency = (input.currency || 'INR').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new RazorpayConfigError('Invalid currency code.', 400);
  }

  const receipt = (input.receipt || `rcpt_${Date.now()}`).trim().slice(0, 40);
  const client = getRazorpayClient();

  const order = await client.orders.create({
    amount,
    currency,
    receipt,
    notes: input.notes,
  });

  return {
    order_id: String(order.id),
    amount: Number(order.amount),
    currency: String(order.currency),
  };
}

/**
 * Verifies Razorpay Standard Checkout payment signature:
 * HMAC-SHA256(order_id + "|" + payment_id, RAZORPAY_KEY_SECRET)
 */
export function verifyRazorpayPaymentSignature(
  orderId: string,
  paymentId: string,
  signature: string,
  secretOverride?: string
): boolean {
  const secret =
    (process.env.NODE_ENV !== 'production' ? secretOverride : undefined) ||
    process.env.RAZORPAY_KEY_SECRET?.trim() ||
    '';
  if (!secret || !orderId || !paymentId || !signature) return false;

  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const receivedBuf = Buffer.from(signature.trim(), 'hex');
  if (expectedBuf.length === 0 || expectedBuf.length !== receivedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

/**
 * Extracts HTTP status code from Razorpay SDK errors cleanly.
 */
export function classifyRazorpayError(err: unknown): { status: number; message: string } {
  if (err instanceof RazorpayConfigError) {
    return { status: err.statusCode, message: err.message };
  }
  if (err && typeof err === 'object') {
    const record = err as { statusCode?: number; error?: { description?: string; code?: string } };
    if (record.statusCode === 401) {
      return {
        status: 401,
        message: record.error?.description || 'Razorpay authentication failed. Verify API credentials.',
      };
    }
    if (record.error?.description) {
      return {
        status: 500,
        message: record.error.description,
      };
    }
  }
  return {
    status: 500,
    message: 'Failed to communicate with Razorpay API.',
  };
}
