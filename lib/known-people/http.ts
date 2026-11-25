import { NextResponse } from 'next/server.js';
import { KnownPeopleError } from './store.ts';

/** Embeddings are biometric data: never cached anywhere between server and tab. */
export const knownPeopleHeaders = { 'Cache-Control': 'no-store, max-age=0', Pragma: 'no-cache' };

export function knownPeopleErrorResponse(error: unknown) {
  if (error instanceof KnownPeopleError) {
    return NextResponse.json({ error: error.message }, { status: error.status, headers: knownPeopleHeaders });
  }
  throw error;
}
