/**
 * `refazerPdf`: o PDF de um documento guardado sai da `/api/answers`, com zero
 * respostas — a rota que redesenha sem chamar modelo. Sem rede: o transporte é
 * injetado.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installChromeStorageMock } from '@/test/chromeStorageMock';
import { PDF_INDISPONIVEL, refazerPdf } from './pdfDoDocumento';

const geracao = {
  documentType: 'ata',
  documentData: { metadata: { date: '20/10/2026' } },
  gaps: [],
  tituloDaReuniao: '[TESTE] Alinhamento',
};

const json = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  installChromeStorageMock({ local: {} });
});

describe('refazerPdf', () => {
  it('manda a estrutura guardada à /api/answers, sem respostas, e devolve o PDF', async () => {
    const transporte = vi.fn(async () => json({ html: '<p/>', pdf: 'JVBERi0=' }));
    const r = await refazerPdf(geracao, transporte as unknown as typeof fetch);

    expect(r).toEqual({ status: 'ok', pdf: 'JVBERi0=' });
    const [url, init] = transporte.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/api\/answers$/);
    expect(JSON.parse(String(init.body))).toEqual({
      documentType: 'ata',
      documentData: geracao.documentData,
      gaps: [],
      answers: [],
      title: '[TESTE] Alinhamento',
    });
  });

  it('servidor respondeu sem PDF (falhou do lado dele): erro dito, não download vazio', async () => {
    const transporte = vi.fn(async () => json({ html: '<p/>' }));
    expect(await refazerPdf(geracao, transporte as unknown as typeof fetch)).toEqual({
      status: 'erro',
      message: PDF_INDISPONIVEL,
    });
  });

  it('recusa do servidor vira erro com frase para a tela (a de `mensagemDeRecusa`)', async () => {
    const transporte = vi.fn(async () => json({ error: 'qualquer' }, 400));
    const r = await refazerPdf(geracao, transporte as unknown as typeof fetch);
    expect(r).toMatchObject({ status: 'erro', message: expect.stringMatching(/\S/) });
  });

  it('sem conexão: erro, sem lançar', async () => {
    const transporte = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const r = await refazerPdf(geracao, transporte as unknown as typeof fetch);
    expect(r.status).toBe('erro');
  });
});
