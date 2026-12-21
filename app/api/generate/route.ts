import { NextResponse, type NextRequest } from "next/server";
import { containsKatakana } from "@/lib/japanese";

export const runtime = "nodejs";

interface AiQuestion {
  text: string;
  prompt: string;
  options: string[];
  answer: string;
  explanation: string;
}

const PLACEHOLDER_KEYS = [
  "isi-secret-key-anda",
  "your-api-key",
  "your_api_key",
  "sk-xxx",
];

function normalizeApiUrl(raw: string): string {
  const url = raw.trim().replace(/\/+$/, "");
  if (url === "") return "";
  if (/\/chat\/completions$/.test(url)) return url;
  if (/\/v1$/.test(url)) return `${url}/chat/completions`;
  return url;
}

function readConfig() {
  const url = normalizeApiUrl(process.env.AI_API_URL ?? "");
  const key = (process.env.AI_API_KEY ?? "").trim();
  const model = (process.env.AI_MODEL ?? "").trim();
  const configured =
    url !== "" &&
    key !== "" &&
    model !== "" &&
    !PLACEHOLDER_KEYS.includes(key.toLowerCase());
  return { url, key, model, configured };
}

function json(payload: Record<string, unknown>, status = 200) {
  return NextResponse.json(payload, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractContent(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    let out = "";
    for (const part of value) {
      if (isRecord(part) && typeof part.text === "string") {
        out += part.text;
      }
    }
    return out;
  }
  return "";
}

function extractJson(text: string): Record<string, unknown> | null {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  try {
    const parsed: unknown = JSON.parse(cleaned);
    if (isRecord(parsed)) return parsed;
  } catch {
    // lanjut ke fallback di bawah
  }
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function normalizeQuestions(
  decoded: Record<string, unknown>,
  max: number
): AiQuestion[] {
  const list = decoded.questions;
  if (!Array.isArray(list)) return [];
  const out: AiQuestion[] = [];
  for (const raw of list) {
    if (!isRecord(raw)) continue;
    const text = typeof raw.text === "string" ? raw.text.trim() : "";
    const answer = typeof raw.answer === "string" ? raw.answer.trim() : "";
    if (!text || !answer || !Array.isArray(raw.options)) continue;
    if (containsKatakana(text)) continue;

    let options: string[] = [];
    for (const opt of raw.options) {
      if (typeof opt !== "string") continue;
      const value = opt.trim();
      if (value && !options.includes(value)) options.push(value);
    }
    if (options.length < 2 || !options.includes(answer)) continue;
    if (options.length > 4) {
      const others = options.filter((opt) => opt !== answer).slice(0, 3);
      options = [answer, ...others];
    }

    const prompt = typeof raw.prompt === "string" ? raw.prompt.trim() : "";
    const explanation =
      typeof raw.explanation === "string" ? raw.explanation.trim() : "";
    out.push({
      text,
      prompt: prompt || "Apa bacaan / arti dari teks berikut?",
      options,
      answer,
      explanation,
    });
    if (out.length >= max) break;
  }
  return out;
}

export async function GET(request: NextRequest) {
  if (request.nextUrl.searchParams.get("action") === "status") {
    const { configured, model } = readConfig();
    return json({ ok: true, configured, model: configured ? model : null });
  }
  return json(
    {
      ok: false,
      error: "Gunakan GET ?action=status atau POST untuk membuat soal.",
    },
    405
  );
}

export async function POST(request: NextRequest) {
  const config = readConfig();
  if (!config.configured) {
    return json(
      {
        ok: false,
        error:
          "AI belum dikonfigurasi. Isi AI_API_URL, AI_API_KEY, dan AI_MODEL di file .env.",
      },
      503
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "Body request harus berupa JSON yang valid." }, 400);
  }
  if (!isRecord(body)) {
    return json({ ok: false, error: "Body request harus berupa objek JSON." }, 400);
  }

  const mode = typeof body.mode === "string" ? body.mode : "mixed";
  if (!["hiragana", "vocab", "mixed"].includes(mode)) {
    return json(
      { ok: false, error: "Mode tidak valid. Gunakan hiragana, vocab, atau mixed." },
      400
    );
  }
  const rawCount =
    typeof body.count === "number" && Number.isFinite(body.count)
      ? Math.trunc(body.count)
      : 10;
  const count = Math.min(20, Math.max(1, rawCount));

  const modeRule =
    mode === "hiragana"
      ? "Semua soal menampilkan satu huruf/suku kata hiragana (contoh: あ, きゃ, ぽ) dan menanyakan cara bacanya dalam romaji. Hiragana saja, tanpa katakana atau kanji."
      : mode === "vocab"
        ? "Semua soal menampilkan satu kata N5 dalam hiragana (contoh: がっこう, たべる) dan menanyakan artinya dalam bahasa Indonesia. Hiragana saja, tanpa katakana atau kanji."
        : "Campur soal hiragana (tanya romaji) dan soal kosakata N5 (tanya arti bahasa Indonesia). Hiragana saja, tanpa katakana atau kanji.";

  const userPrompt = `Buat ${count} soal pilihan ganda latihan bahasa Jepang N5 untuk pelajar Indonesia.

Aturan:
- ${modeRule}
- Setiap soal punya 4 pilihan jawaban unik berupa string, tepat 1 jawaban benar, dan penjelasan singkat dalam bahasa Indonesia.
- Gunakan romanisasi Hepburn untuk jawaban romaji.
- Tampilkan teks Jepang tanpa romaji pada field "text".
- Jangan memakai katakana atau kanji; tulis semua kata Jepang dalam hiragana. Lewati kata serapan yang biasanya ditulis katakana.
- Field "prompt" berisi instruksi singkat dalam bahasa Indonesia, misalnya "Huruf hiragana ini dibaca apa?" atau "Apa arti kata ini?".
- Acak posisi jawaban benar. Jangan mengulang soal yang sama.

Balas HANYA dengan JSON valid berikut (tanpa teks lain):
{"questions":[{"text":"...","prompt":"...","options":["...","...","...","..."],"answer":"...","explanation":"..."}]}

Nilai "answer" harus sama persis dengan salah satu string di "options".`;

  const payload = {
    model: config.model,
    messages: [
      {
        role: "system",
        content:
          "Kamu adalah guru bahasa Jepang N5 untuk pelajar Indonesia. Selalu membalas HANYA dengan JSON valid tanpa markdown.",
      },
      { role: "user", content: userPrompt },
    ],
    temperature: 0.8,
    // Model reasoning memakai token untuk reasoning_content sebelum final content.
    max_tokens: 4096,
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  let upstream: Response | null = null;
  let fetchError: unknown = null;
  try {
    upstream = await fetch(config.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.key}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (error) {
    fetchError = error;
  } finally {
    clearTimeout(timer);
  }

  if (!upstream) {
    const detail = fetchError instanceof Error ? fetchError.message : "tidak diketahui";
    return json({ ok: false, error: `Gagal menghubungi API AI: ${detail}` }, 502);
  }

  const responseText = await upstream.text();
  if (!upstream.ok) {
    let message = "";
    try {
      const parsed: unknown = JSON.parse(responseText);
      if (isRecord(parsed)) {
        const err = parsed.error;
        if (isRecord(err) && typeof err.message === "string") message = err.message;
        else if (typeof parsed.message === "string") message = parsed.message;
      }
    } catch {
      // abaikan respons error non-JSON
    }
    return json(
      {
        ok: false,
        error: `API AI mengembalikan status ${upstream.status}${message ? `: ${message}` : "."}`,
      },
      502
    );
  }

  let data: unknown;
  try {
    data = JSON.parse(responseText);
  } catch {
    data = null;
  }

  let content = "";
  let finishReason = "";
  if (isRecord(data) && Array.isArray(data.choices)) {
    const first = data.choices[0];
    if (isRecord(first)) {
      if (typeof first.finish_reason === "string") finishReason = first.finish_reason;
      if (isRecord(first.message)) content = extractContent(first.message.content);
    }
  }
  if (!content.trim()) {
    const error =
      finishReason === "length"
        ? "Model kehabisan token sebelum menghasilkan soal (reasoning). Coba model non-reasoning atau naikkan batas token."
        : "Respons API AI tidak berisi soal.";
    return json({ ok: false, error }, 502);
  }

  const decoded = extractJson(content);
  if (!decoded) {
    return json({ ok: false, error: "Respons API AI bukan JSON yang valid." }, 502);
  }

  const questions = normalizeQuestions(decoded, count);
  if (questions.length === 0) {
    return json(
      { ok: false, error: "Soal dari API AI tidak valid atau kosong. Coba lagi." },
      502
    );
  }

  return json({ ok: true, model: config.model, questions });
}

