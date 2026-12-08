/**
 * Refaz o PDF de um documento do catálogo já guardado.
 *
 * ── Por que existe ───────────────────────────────────────────────────────
 *
 * O PDF vinha só na resposta de `/api/generate` e vivia no estado do cartão
 * que aparece logo depois de gerar. A coleção guardava o texto e o HTML, não
 * o PDF; fora daquele cartão — a seção Documentos, o pedido ao Taq — não
 * havia PDF nenhum, e a pessoa via "a ata não sai em PDF" (08/12/2026). O
 * servidor gerava o arquivo o tempo todo.
 *
 * ── Por que pela `/api/answers` ──────────────────────────────────────────
 *
 * Ela redesenha HTML e PDF a partir do `documentData`, de forma determinística:
 * não chama modelo, não gasta cota, responde em segundos. Com zero respostas,
 * devolve exatamente o documento da geração. Exige identidade como as rotas
 * de IA (`autorizarIa` com `cobrar: false`), por isso passa por `fetchDeIa`.
 */
import {
  SERVER_BASE_URL,
  SERVER_SHARED_KEY,
  SERVER_SHARED_KEY_HEADER,
} from '@/shared/config/serverConfig';
import { fetchDeIa } from '@/shared/services/identidade';
import { comPrazo, mensagemDeRecusa, PRAZO_ESGOTADO, semConexao } from '@/shared/services/respostaDoServidor';
import type { GeracaoGuardada } from '@/features/documents/store';

export type PdfRefeito = { status: 'ok'; pdf: string } | { status: 'erro'; message: string };

/** O servidor respondeu, mas o PDF falhou do lado dele (o HTML saiu). */
export const PDF_INDISPONIVEL =
  'O servidor não conseguiu montar o PDF agora. Tente de novo em instantes.';

export async function refazerPdf(
  geracao: GeracaoGuardada,
  transporte: typeof fetch = fetch,
): Promise<PdfRefeito> {
  const corte = comPrazo(undefined);
  let corpo: { pdf?: unknown };
  try {
    const resposta = await fetchDeIa(
      `${SERVER_BASE_URL}/api/answers`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [SERVER_SHARED_KEY_HEADER]: SERVER_SHARED_KEY,
        },
        body: JSON.stringify({
          documentType: geracao.documentType,
          documentData: geracao.documentData,
          gaps: geracao.gaps,
          answers: [],
          ...(geracao.tituloDaReuniao ? { title: geracao.tituloDaReuniao } : {}),
        }),
        signal: corte.signal,
      },
      transporte,
    );
    if (!resposta.ok) {
      return { status: 'erro', message: await mensagemDeRecusa(resposta, '/api/answers') };
    }
    corpo = (await resposta.json()) as { pdf?: unknown };
  } catch {
    if (corte.esgotado()) return { status: 'erro', message: PRAZO_ESGOTADO };
    return { status: 'erro', message: semConexao('/api/answers') };
  }
  return typeof corpo.pdf === 'string' && corpo.pdf
    ? { status: 'ok', pdf: corpo.pdf }
    : { status: 'erro', message: PDF_INDISPONIVEL };
}
