import { NextRequest, NextResponse } from 'next/server.js';
import { readJsonObject, bodyErrorStatus } from '../../../lib/http/request-body.ts';
import { verifySessionToken, SESSION_COOKIE } from '../../../lib/session.ts';
import { respondWithStore } from '../../../lib/db/store-response.ts';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '../../../lib/http/same-origin.ts';
import { createKnownPerson, listKnownPeople } from '../../../lib/known-people/store.ts';
import { knownPeopleErrorResponse as knownPeopleError, knownPeopleHeaders as noStoreHeaders } from '../../../lib/known-people/http.ts';

export const runtime = 'nodejs';

// 12 face (128-d) and 24 body (512-d) samples as JSON numbers.
const MAX_BODY_BYTES = 400 * 1024;

export async function GET(request: NextRequest) {
  if (!await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value)) {
    return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  }
  return respondWithStore('known-people', noStoreHeaders, async () => (
    NextResponse.json({ people: await listKnownPeople() }, { headers: noStoreHeaders })
  ));
}

/** Enrol one person: { name, consent: true, consentNote?, embeddings: number[128][], bodyEmbeddings?: number[512][] }. */
export async function POST(request: NextRequest) {
  if (!isSameOriginRequest(request.headers)) {
    return NextResponse.json(CROSS_ORIGIN_REJECTION.body, { status: CROSS_ORIGIN_REJECTION.status, headers: CROSS_ORIGIN_REJECTION.headers });
  }
  if (!await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value)) {
    return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  }
  let body: Record<string, unknown>;
  try { body = await readJsonObject(request, MAX_BODY_BYTES); }
  catch (error) { return NextResponse.json({ error: 'Dữ liệu đăng ký không hợp lệ.' }, { status: bodyErrorStatus(error), headers: noStoreHeaders }); }
  return respondWithStore('known-people', noStoreHeaders, async () => {
    try {
      const person = await createKnownPerson({ name: body.name, consent: body.consent, consentNote: body.consentNote, embeddings: body.embeddings, bodyEmbeddings: body.bodyEmbeddings });
      return NextResponse.json({ person: { ...person, embeddings: person.embeddings.length, bodyEmbeddings: person.bodyEmbeddings.length } }, { status: 201, headers: noStoreHeaders });
    } catch (error) { return knownPeopleError(error); }
  });
}
