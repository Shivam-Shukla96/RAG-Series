import { localOllama } from "./client.js";
import { MODEL_NAME_LOCAL } from "./config.js";

/**
 * Translate a Hinglish/Hindi-English chat chunk into clear literal English
 * while preserving speaker names and line structure for accurate embeddings.
 */
export async function translateChunkToEnglish(chunkText, keepAlive = "5m") {
    const prompt = `Summarize this Hinglish chat snippet in 1-2 short English sentences (who said what and key topics). Output ONLY the English summary.

${chunkText}`;

    const res = await localOllama.chat({
        model: MODEL_NAME_LOCAL,
        messages: [{ role: "user", content: prompt }],
        options: { temperature: 0.1, num_ctx: 1024, num_predict: 55 },
        keep_alive: keepAlive
    });

    return res.message.content.trim() || chunkText;
}

/**
 * Translate a user's Hinglish query into clear English for semantic retrieval.
 */
export async function translateQueryToEnglish(query) {
    const prompt = `Translate this Hinglish chat message to short English (no quotes): ${query}`;

    const res = await localOllama.chat({
        model: MODEL_NAME_LOCAL,
        messages: [{ role: "user", content: prompt }],
        options: { temperature: 0.1, num_ctx: 512, num_predict: 35 }
    });

    return res.message.content.trim() || query;
}

/**
 * Rewrite an English draft reply into casual Romanized Hinglish matching the persona's real style.
 * Returns an async stream from Ollama.
 */
export async function rewriteToHinglishStream(englishReply, { personaName = "", styleSamples = [] } = {}) {
    const styleBlock = styleSamples.length
        ? `\nMatch the casual Hinglish texting style & slang of these real messages from ${personaName || "the speaker"}:\n- ${styleSamples.slice(0, 4).join("\n- ")}\n`
        : "";

    const prompt = `Rewrite the reply below into casual Romanized Hinglish (Hindi written in English letters, mixed with everyday English words) as a short DM/WhatsApp text.
${styleBlock}
Rules:
- Keep the exact same meaning and facts as the draft reply.
- Use Roman script only (a-z), NEVER Devanagari script.
- Sound casual, natural, and short like a friend texting (1-2 lines max).
- Output ONLY the rewritten Hinglish text, with NO quotes, NO speaker name prefix, and NO explanation.

Draft reply: ${englishReply}`;

    return await localOllama.chat({
        model: MODEL_NAME_LOCAL,
        messages: [{ role: "user", content: prompt }],
        options: { temperature: 0.6, num_ctx: 1024, num_predict: 65 },
        stream: true
    });
}
