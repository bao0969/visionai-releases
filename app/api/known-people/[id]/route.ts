import { NextRequest, NextResponse } from 'next/server.js';
import { readJsonObject, bodyErrorStatus } from '../../../../lib/http/request-body.ts';
import { verifySessionToken, SESSION_COOKIE } from '../../../../lib/session.ts';
import { respondWithStore } from '../../../../lib/db/store-response.ts';
import { CROSS_ORIGIN_REJECTION, isSameOriginRequest } from '../../../../lib/http/same-origin.ts';
import { addEmbeddings, deleteKnownPerson, renameKnownPerson } from '../../../../lib/known-people/store.ts';
import { knownPeopleErrorResponse as knownPeopleError, knownPeopleHeaders as noStoreHeaders } from '../../../../lib/known-people/http.ts';

export const runtime = 'nodejs';
const MAX_BODY_BYTES = 400 * 1024;
const ID = /^kp-[0-9a-f-]{36}$/;

type Context = { params: Promise<{ id: string }> };

async function guard(request: NextRequest, context: Context): Promise<NextResponse | string> {
  if (!isSameOriginRequest(request.headers)) {
    return NextResponse.json(CROSS_ORIGIN_REJECTION.body, { status: CROSS_ORIGIN_REJECTION.status, headers: CROSS_ORIGIN_REJECTION.headers });
  }
  if (!await verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value)) {
    return NextResponse.json({ error: 'Chưa đăng nhập.' }, { status: 401, headers: noStoreHeaders });
  }
  const { id } = await context.params;
  if (!ID.test(id)) return NextResponse.json({ error: 'Không tìm thấy người này.' }, { status: 404, headers: noStoreHeaders });
  return id;
}

/** { embeddings?, bodyEmbeddings? } adds face and/or body samples; { name } renames. */
export async function PATCH(request: NextRequest, context: Context) {
  const id = await guard(request, context);
  if (typeof id !== 'string') return id;
  let body: Record<string, unknown>;
  try { body = await readJsonObject(request, MAX_BODY_BYTES); }
  catch (error) { return NextResponse.json({ error: 'Dữ liệu không hợp lệ.' }, { status: bodyErrorStatus(error), headers: noStoreHeaders }); }
  return respondWithStore('known-people', noStoreHeaders, async () => {
    try {
      if (body.embeddings !== undefined || body.bodyEmbeddings !== undefined) {
        return NextResponse.json({ samples: await addEmbeddings(id, body.embeddings, body.bodyEmbeddings) }, { headers: noStoreHeaders });
      }
      if (body.name !== undefined) {
        return await renameKnownPerson(id, body.name)
          ? NextResponse.json({ renamed: true }, { headers: noStoreHeaders })
          : NextResponse.json({ error: 'Không tìm thấy người này.' }, { status: 404, headers: noStoreHeaders });
      }
      return NextResponse.json({ error: 'Không có thay đổi.' }, { status: 400, headers: noStoreHeaders });
    } catch (error) { return knownPeopleError(error); }
  });
}

/** Deletes the person and every stored face sample. */
export async function DELETE(request: NextRequest, context: Context) {
  const id = await guard(request, context);
  if (typeof id !== 'string') return id;
  return respondWithStore('known-people', noStoreHeaders, async () => (
    await deleteKnownPerson(id)
      ? NextResponse.json({ deleted: true }, { headers: noStoreHeaders })
      : NextResponse.json({ error: 'Không tìm thấy người này.' }, { status: 404, headers: noStoreHeaders })
  ));
}
