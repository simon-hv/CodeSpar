/**
 * Hand-off of the home page's quick "Generate" field to the generator form. Kept in
 * sessionStorage (not the URL) so a long pasted offer never ends up in history or logs.
 */
const KEY = 'codespar:offer-draft';

export type OfferDraft = { source: 'url'; value: string } | { source: 'text'; value: string };

export function classifyOffer(raw: string): OfferDraft {
  const value = raw.trim();
  return /^https?:\/\/\S+$/i.test(value) ? { source: 'url', value } : { source: 'text', value };
}

export function saveOfferDraft(raw: string) {
  try {
    sessionStorage.setItem(KEY, raw.trim());
  } catch {
    // storage unavailable: the form simply starts empty
  }
}

/** Pending draft, if any (pure: safe in a state initializer). */
export function readOfferDraft(): OfferDraft | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    return raw ? classifyOffer(raw) : null;
  } catch {
    return null;
  }
}

export function clearOfferDraft() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // ignore
  }
}
