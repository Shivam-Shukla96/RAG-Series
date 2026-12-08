import { cloudOllama } from './client.js';
import { embed } from './embedder.js';
import { getOrCreateCollection, queryCollection } from './vectorstore.js';
import { translateQueryToEnglish } from './translator.js';
import natural from 'natural';

const TfIdf = natural.TfIdf;

// --- BM25-style keyword search using TF-IDF from the `natural` package ---
function bm25Search(query, documents, k = 10) {
    const tfidf = new TfIdf();
    documents.forEach(doc => tfidf.addDocument(doc));

    const scores = [];
    tfidf.tfidfs(query, (i, measure) => {
        scores.push({ index: i, score: measure, document: documents[i] });
    });


    return scores
        .filter(item => item.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, k);
}


// --- Reciprocal Rank Fusion: merges multiple ranked record lists by ID ---
function reciprocalRankFusionById(rankedLists, k = 60) {
    const scores = new Map();
    const recordMap = new Map();

    for (const list of rankedLists) {
        list.forEach((record, rank) => {
            recordMap.set(record.id, record);
            scores.set(record.id, (scores.get(record.id) || 0) + 1 / (k + rank + 1));
        });
    }

    return [...scores.entries()]
        .sort(([, a], [, b]) => b - a)
        .map(([id, score]) => ({ ...recordMap.get(id), score }));
}

async function getAllStoredRecords() {
    try {
        const collection = await getOrCreateCollection("my-docs");
        const stored = await collection.get({ include: ["documents", "metadatas"] });
        const ids = stored?.ids || [];
        const docs = stored?.documents || [];
        const metas = stored?.metadatas || [];

        const records = ids.map((id, i) => ({
            id,
            english: docs[i] || "",
            original: metas[i]?.originalText || docs[i] || "",
            chunkIndex: metas[i]?.chunkIndex ?? i
        }));

        return records.sort((a, b) => a.chunkIndex - b.chunkIndex);
    } catch {
        return [];
    }
}

async function getAllStoredDocs() {
    const records = await getAllStoredRecords();
    return records.map(r => r.original);
}

async function vectorSearch(query, numResults = 3) {
    try {
        const collection = await getOrCreateCollection("my-docs");
        const queryEmb = await embed(query);
        const count = await collection.count();
        if (count === 0) {
            console.warn("⚠️ ChromaDB collection 'my-docs' is empty! Please run 'node ingest.js' first.");
            return [];
        }
        const results = await queryCollection(collection, queryEmb, Math.min(numResults, count));
        const ids = results.ids?.[0] || [];
        const docs = results.documents?.[0] || [];
        const metas = results.metadatas?.[0] || [];

        return ids.map((id, i) => ({
            id,
            english: docs[i] || "",
            original: metas[i]?.originalText || docs[i] || ""
        }));
    } catch (error) {
        if (error.code === 'ECONNREFUSED' || error.message?.includes('fetch failed')) {
            console.error("❌ Connection failed: Please verify that ChromaDB (port 8000) and Ollama (port 11434) are running.");
        } else {
            console.error("❌ Vector search error:", error.message);
        }
        return [];
    }
}

function extractSpeakerAndMessage(line) {
    // Matches "[time, date] Name: msg", "date, time - Name: msg", or "Name: msg"
    const bracketMatch = line.match(/^\[[^\]]+\]\s*([^:\n]{1,40}):\s*(.*)$/);
    if (bracketMatch) {
        return { speaker: bracketMatch[1].trim(), message: bracketMatch[2].trim() };
    }

    const dashMatch = line.match(/^\d{1,2}\/\d{1,2}\/\d{2,4}[^-\n]*-\s*([^:\n]{1,40}):\s*(.*)$/);
    if (dashMatch) {
        return { speaker: dashMatch[1].trim(), message: dashMatch[2].trim() };
    }

    const plainMatch = line.match(/^([A-Za-z][A-Za-z0-9 _.-]{1,35}):\s*(.*)$/);
    if (plainMatch) {
        return { speaker: plainMatch[1].trim(), message: plainMatch[2].trim() };
    }

    return null;
}

export async function getChatParticipants() {
    const docs = await getAllStoredDocs();
    const counts = new Map();

    for (const doc of docs) {
        for (const line of doc.split(/\r?\n/)) {
            const parsed = extractSpeakerAndMessage(line.trim());
            if (parsed?.speaker) {
                counts.set(parsed.speaker, (counts.get(parsed.speaker) || 0) + 1);
            }
        }
    }

    return [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([name]) => name);
}

export async function getPersonaStyleSamples(personaName, limit = 6) {
    if (!personaName) return [];
    const docs = await getAllStoredDocs();
    const targetLower = personaName.toLowerCase();
    const samples = [];
    const seen = new Set();

    for (const doc of docs) {
        for (const rawLine of doc.split(/\r?\n/)) {
            const parsed = extractSpeakerAndMessage(rawLine.trim());
            if (parsed && parsed.speaker.toLowerCase() === targetLower && parsed.message && !seen.has(parsed.message)) {
                seen.add(parsed.message);
                samples.push(parsed.message);
                if (samples.length >= limit) return samples;
            }
        }
    }
    return samples;
}

export async function getFewShotDialoguePairs(userName, personaName, maxPairs = 4) {
    if (!userName || !personaName) return [];
    const docs = await getAllStoredDocs();
    const userLower = userName.toLowerCase();
    const personaLower = personaName.toLowerCase();

    // Reconstruct ordered turns, merging consecutive messages from the same speaker
    const turns = [];
    const seenLines = new Set();

    for (const doc of docs) {
        for (const rawLine of doc.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line || seenLines.has(line)) continue;
            seenLines.add(line);

            const parsed = extractSpeakerAndMessage(line);
            if (!parsed) {
                // Continuation line belonging to the previous message
                if (turns.length > 0) {
                    turns[turns.length - 1].text += `\n${line}`;
                }
                continue;
            }

            if (!parsed.message) continue;
            const last = turns[turns.length - 1];
            if (last && last.speakerLower === parsed.speaker.toLowerCase()) {
                last.text += `\n${parsed.message}`;
            } else {
                turns.push({
                    speakerLower: parsed.speaker.toLowerCase(),
                    text: parsed.message
                });
            }
        }
    }

    // Pair consecutive userName -> personaName turns into chat messages
    const messages = [];
    for (let i = 0; i < turns.length - 1; i++) {
        if (turns[i].speakerLower === userLower && turns[i + 1].speakerLower === personaLower) {
            const uText = turns[i].text.trim();
            const pText = turns[i + 1].text.trim();
            if (uText && pText) {
                messages.push({ role: "user", content: uText });
                messages.push({ role: "assistant", content: pText });
                if (messages.length >= maxPairs * 2) break;
                i++; // advance past the paired assistant turn
            }
        }
    }

    return messages;
}

export async function hybridSearch(rawQuery, englishQuery = rawQuery, k = 60, topN = 3) {
    // 1. Vector search on English-translated query against English-embedded chunks
    const vectorResults = await vectorSearch(englishQuery, topN);

    // 2. BM25 keyword search across both original Hinglish & English representations
    const allRecords = await getAllStoredRecords();
    const pool = allRecords.length ? allRecords : vectorResults;

    const bm25Original = bm25Search(rawQuery, pool.map(r => r.original), topN)
        .map(item => pool[item.index]);
    const bm25English = bm25Search(englishQuery, pool.map(r => r.english), topN)
        .map(item => pool[item.index]);

    // 3. Reciprocal Rank Fusion by chunk ID
    return reciprocalRankFusionById([vectorResults, bm25Original, bm25English], k).slice(0, topN);
}


async function webSearch(query, numResults = 3) {
    try {
        const result = await cloudOllama.webSearch({
            query,
            maxResults: numResults,
            sort: 'relevance',
            time: '1w',
            safe: 'active',
            lang: 'en'
        });

        if (!result || !Array.isArray(result.results)) return [];
        return result.results;
    } catch (error) {
        console.warn("Web search error:", error.message);
        return [];
    }
}

async function getDualContext(rawQuery, enableWebSearch = false) {
    const englishQuery = await translateQueryToEnglish(rawQuery);
    let localDocs = [];
    let webSources = [];

    if (enableWebSearch) {
        const [localResult, webResult] = await Promise.allSettled([
            hybridSearch(rawQuery, englishQuery),
            webSearch(englishQuery, 3)
        ]);
        localDocs = localResult?.status === 'fulfilled' ? localResult.value : [];
        webSources = webResult?.status === 'fulfilled' ? webResult.value : [];
    } else {
        localDocs = await hybridSearch(rawQuery, englishQuery);
    }

    if (!localDocs) throw new Error("Local search failed");
    let context = "";

    // 1. Append Dual-Representation Local Document Context (English meaning + Original Hinglish)
    if (localDocs && localDocs.length > 0) {
        localDocs.forEach((doc, idx) => {
            context += `--- Chat Memory ${idx + 1} ---\n`;
            if (doc.english && doc.original && doc.english !== doc.original) {
                context += `[English Meaning]:\n${doc.english}\n[Original Hinglish]:\n${doc.original}\n\n`;
            } else {
                context += `${doc.original || doc.english}\n\n`;
            }
        });
    }

    // 2. Append Web Search Context
    if (webSources && webSources.length > 0) {
        context += "=== Web Search Results ===\n";
        for (const src of webSources) {
            if (typeof src === 'string') {
                context += `${src}\n\n`;
            } else {
                context += src.title ? `Title : ${src?.title}\n` : "";
                context += src.url ? `URL : ${src?.url}\n` : "";
                context += src.content ? `Content : ${src?.content}\n\n` : "";
                context += src.snippet ? `Snippet : ${src?.snippet}\n\n` : "";
            }
        }
    }

    return { context, englishQuery };
}

async function getContext(query, enableWebSearch = false) {
    const { context } = await getDualContext(query, enableWebSearch);
    return context;
}

export { getContext, getDualContext, webSearch, vectorSearch };