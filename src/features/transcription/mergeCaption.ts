/**
 * Fusão do texto visível de uma linha de legenda com o que já foi capturado —
 * função pura, e a peça que decide se a transcrição fica inteira ou sai porca.
 *
 * O Google Meet NÃO entrega falas prontas. Ele mantém uma janela rolante de
 * legendas e mexe nela o tempo todo:
 *
 *  1. a fala cresce      "bom dia"        → "bom dia pessoal"
 *  2. o fim é reescrito  "o orcamento"    → "o orçamento."      (correção)
 *  3. o começo é CORTADO "bom dia pessoal vamos" → "pessoal vamos falar"
 *     (a janela rolou; o começo saiu do DOM, mas foi dito)
 *  4. a linha é reusada  "bom dia pessoal" → "então sobre o orçamento"
 *     (o Meet reaproveita o nó para outra fala)
 *
 * O código antigo tratava tudo como o caso 1: sobrescrevia o texto do segmento
 * com o visível. No caso 3 isso ENCOLHE a transcrição (o que foi dito some da
 * tela, o bug do "eu falo e não aparece") e no caso 4 gruda duas falas numa só.
 *
 * A comparação é feita em PALAVRAS NORMALIZADAS (sem acento, sem pontuação,
 * minúsculas) porque o reconhecedor do Meet reescreve acento e pontuação no
 * meio da frase o tempo todo: comparar caractere a caractere daria "fala nova"
 * a cada correção de acento.
 */

export interface CaptionMerge {
  /** O texto que o segmento deve passar a ter. */
  text: string;
  /** true quando o visível é outra fala: o chamador abre um segmento novo. */
  startNewSegment: boolean;
}

/** Palavras em comum necessárias para acreditar num corte de cabeça (caso 3). */
const MIN_OVERLAP_WORDS = 3;

/** Palavras iniciais iguais que caracterizam "mesma fala, fim reescrito". */
const REWRITE_HEAD_WORDS = 3;

/** Teto de crescimento de um segmento, em caracteres. */
const MAX_SEGMENT_CHARS = 4000;

const DIACRITICS = /[̀-ͯ]/g;
const NON_WORD = /[^\p{L}\p{N}]/gu;

/** Palavra comparável: sem acento, sem pontuação, minúscula. */
function keyOf(word: string): string {
  return word
    .normalize('NFD')
    .replace(DIACRITICS, '')
    .replace(NON_WORD, '')
    .toLowerCase();
}

interface Words {
  raw: string[];
  key: string[];
}

function wordsOf(text: string): Words {
  const raw = text.split(' ').filter((word) => word.length > 0);
  return { raw, key: raw.map(keyOf) };
}

function startsWithWords(outer: readonly string[], inner: readonly string[]): boolean {
  if (inner.length === 0 || inner.length > outer.length) return false;
  return inner.every((word, index) => outer[index] === word);
}

/**
 * Folga, em palavras, para procurar o começo do visível ANTES do ponto em que
 * ele cobriria o fim do que já temos. Ver `alinharNoFim`.
 */
const FOLGA_DE_ALINHAMENTO = 30;

/**
 * Onde o COMEÇO do visível cai dentro do FIM do que já temos (caso 3).
 *
 * A versão antiga só aceitava "o fim do que temos é exatamente o começo do
 * visível". Bastava o Meet reescrever UMA palavra no fim (correção do
 * reconhecedor) ou a janela rolar enquanto o fim ainda mudava para o encaixe
 * falhar: o chunk virava "fala nova", e a transcrição saía com a mesma frase
 * repetida em parágrafos picados — e o que o Meet já tinha tirado da tela,
 * perdido (relato de 18/12/2026, "formatação quebrada e informação faltando").
 * Com a aba do Meet atrás, a varredura é rara e esse descompasso é a regra.
 *
 * Agora o visível pode começar em qualquer ponto perto do fim do que temos,
 * desde que pelo menos `MIN_OVERLAP_WORDS` palavras batam. Só perto do fim
 * (`FOLGA_DE_ALINHAMENTO`): três palavras comuns lá no começo de uma fala
 * longa não podem fazer a transcrição ser cortada.
 *
 * Devolve a posição `p` (palavras de `committed` que ficam) e quantas batem.
 */
function alinharNoFim(
  committed: Words,
  visible: Words,
): { p: number; batem: number } | null {
  const total = committed.key.length;
  const inicio = Math.max(0, total - visible.key.length - FOLGA_DE_ALINHAMENTO);
  for (let p = inicio; p <= total - MIN_OVERLAP_WORDS; p += 1) {
    const batem = Math.min(total - p, visible.key.length);
    if (batem < MIN_OVERLAP_WORDS) continue;
    // As primeiras palavras têm de bater; depois delas, o reconhecedor pode ter
    // trocado até `PALAVRAS_REESCRITAS` (o visível, mais novo, prevalece).
    let diferentes = 0;
    for (let i = 0; i < batem && diferentes <= PALAVRAS_REESCRITAS; i += 1) {
      if (committed.key[p + i] === visible.key[i]) continue;
      if (i < MIN_OVERLAP_WORDS) {
        diferentes = Infinity;
        break;
      }
      diferentes += 1;
    }
    if (diferentes <= PALAVRAS_REESCRITAS) return { p, batem };
  }
  return null;
}

/** Palavras do encaixe que o reconhecedor pode ter reescrito. */
const PALAVRAS_REESCRITAS = 2;

/** Quanto a fala pode encolher numa reescrita de fim (caso 2b), em palavras. */
const FOLGA_DE_REESCRITA = 5;

/**
 * Onde o que já temos aparece INTEIRO dentro do visível, depois do começo dele.
 * Acontece no segmento que continua uma fala longa demais (ver o teto): ele
 * guarda só a parte nova, e o visível ainda mostra o fim do segmento anterior.
 */
function posicaoDentroDoVisivel(committed: Words, visible: Words): number {
  const n = committed.key.length;
  if (n < MIN_OVERLAP_WORDS) return -1;
  for (let q = 1; q + n <= visible.key.length; q += 1) {
    let ok = true;
    for (let i = 0; i < n; i += 1) {
      if (visible.key[q + i] !== committed.key[i]) {
        ok = false;
        break;
      }
    }
    if (ok) return q;
  }
  return -1;
}

/**
 * Decide o texto do segmento a partir do que já foi capturado (`committed`) e
 * do que está visível agora na linha de legenda (`visible`). Ambos já
 * sanitizados (espaço simples, sem caracteres de controle).
 *
 * Idempotente: reaplicar com o mesmo `visible` devolve o mesmo texto.
 */
export function mergeVisible(committed: string, visible: string): CaptionMerge {
  if (visible.length === 0) return keep(committed);
  if (committed.length === 0) return keep(visible);
  if (committed === visible) return keep(committed);

  const before = wordsOf(committed);
  const now = wordsOf(visible);

  // Caso 1 e 2a: a fala cresceu (ou só ganhou acento/pontuação no caminho).
  if (startsWithWords(now.key, before.key)) return keep(cap(visible));

  // A linha encolheu mantendo o começo: é a MESMA fala, o Meet ainda não
  // redesenhou o fim. Fica com o texto maior para não perder palavra por causa
  // de um frame intermediário.
  if (startsWithWords(before.key, now.key)) return keep(committed);

  // Caso 3: a janela rolante cortou a cabeça. O que temos até o ponto de
  // encaixe fica; dali em diante vale o visível, que é mais novo (traz as
  // correções do reconhecedor).
  const encaixe = alinharNoFim(before, now);
  if (encaixe) {
    // O visível pode estar todo dentro do que temos (nada novo, mas pode trazer
    // uma correção): o que vem depois dele continua, nada se perde.
    const cabeca = before.raw.slice(0, encaixe.p).join(' ');
    const resto = before.raw.slice(encaixe.p + encaixe.batem).join(' ');
    const text = [cabeca, visible, resto].filter((t) => t.length > 0).join(' ');
    if (encaixe.batem === now.key.length) return keep(cap(text));
    if (text.length <= MAX_SEGMENT_CHARS) return keep(text);
    // Passou do teto: em vez de cortar (o resto da fala sumia em silêncio),
    // a continuação vira um segmento novo só com o que ainda não temos.
    const novo = now.raw.slice(before.key.length - encaixe.p).join(' ');
    return novo.length > 0 ? { text: novo, startNewSegment: true } : keep(committed);
  }

  // Continuação de fala longa: o visível ainda mostra o fim do segmento
  // anterior antes do que já temos aqui. Fica do nosso começo em diante.
  const q = posicaoDentroDoVisivel(before, now);
  if (q > 0) return keep(cap(now.raw.slice(q).join(' ')));

  // Caso 2b: mesmo começo, fim trocado (o reconhecedor corrigiu a frase).
  // Só quando os tamanhos são parecidos: trocar uma fala longa por um visível
  // curto que só divide as três primeiras palavras apagava o resto dela.
  const head = Math.min(REWRITE_HEAD_WORDS, before.key.length, now.key.length);
  if (
    head >= REWRITE_HEAD_WORDS &&
    before.key.length - now.key.length <= FOLGA_DE_REESCRITA &&
    startsWithWords(now.key, before.key.slice(0, head))
  ) {
    return keep(cap(visible));
  }

  // Caso 4: nada em comum. O nó foi reaproveitado para outra fala.
  return { text: visible, startNewSegment: true };
}

function keep(text: string): CaptionMerge {
  return { text, startNewSegment: false };
}

/**
 * Um segmento não cresce para sempre: passando do teto o corte sai num limite
 * de palavra, nunca no meio dela.
 */
function cap(text: string): string {
  if (text.length <= MAX_SEGMENT_CHARS) return text;
  const cut = text.slice(0, MAX_SEGMENT_CHARS);
  const lastSpace = cut.lastIndexOf(' ');
  return lastSpace > MAX_SEGMENT_CHARS * 0.8 ? cut.slice(0, lastSpace) : cut;
}
