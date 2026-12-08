import fs from "fs";
import { getOrCreateCollection, addDocuments, deleteCollection } from "./vectorstore.js";
import { embedBatch } from "./embedder.js";
import { translateChunkToEnglish } from "./translator.js";

const filePath = "./docs/sample.txt";

const text = fs.readFileSync(filePath, "utf-8");

// Group lines into conversational chunks with overlap so chat turns & speaker names stay intact
const rawLines = text
    .toWellFormed()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

// Safeguard: split any extraordinarily long line by code points so emojis are never broken
const maxChunkChars = 1500;
const lines = [];
for (const line of rawLines) {
    const chars = Array.from(line);
    if (chars.length <= maxChunkChars) {
        lines.push(line);
    } else {
        for (let k = 0; k < chars.length; k += maxChunkChars) {
            lines.push(chars.slice(k, k + maxChunkChars).join(""));
        }
    }
}

const overlapLines = 1;
const chunks = [];

let i = 0;
while (i < lines.length) {
    const chunkLines = [];
    let currentLen = 0;
    let j = i;

    while (j < lines.length && (currentLen + lines[j].length + 1 <= maxChunkChars || chunkLines.length === 0)) {
        chunkLines.push(lines[j]);
        currentLen += lines[j].length + 1;
        j++;
    }

    chunks.push(chunkLines.join("\n"));

    if (j >= lines.length) break;
    i = Math.max(i + 1, j - overlapLines);
}

try {
    await deleteCollection("my-docs");
} catch (e) {}

const collection = await getOrCreateCollection("my-docs");

// Step 1: Translate/distill each Hinglish chunk -> English meaning for semantic indexing
console.log(`Starting Dual-Representation ingestion for ${chunks.length} chunks...`);
const englishChunks = [];
for (let k = 0; k < chunks.length; k++) {
    // Unload LLM right after the final chunk so embedding model has full RAM
    const keepAlive = k === chunks.length - 1 ? 0 : "5m";
    const translated = await translateChunkToEnglish(chunks[k], keepAlive);
    englishChunks.push(translated);
    console.log(`Translated ${k + 1}/${chunks.length} chunks to English...`);
}

// Step 2: Generate embeddings on the English representations in batches
const batchSize = 10;
const embeddings = [];
for (let k = 0; k < englishChunks.length; k += batchSize) {
    const batch = englishChunks.slice(k, k + batchSize);
    const batchEmbeddings = await embedBatch(batch);
    embeddings.push(...batchEmbeddings);
    console.log(`Embedded ${Math.min(k + batchSize, englishChunks.length)}/${englishChunks.length} chunks...`);
}

// Step 3: Store English docs + embeddings, with untouched original Hinglish in metadata.originalText
const ids = chunks.map((_, idx) => `chunk_${idx}`);
const metadatas = chunks.map((orig, idx) => ({
    chunkIndex: idx,
    source: 'sample.txt',
    originalText: orig
}));

for (let k = 0; k < chunks.length; k += batchSize) {
    await addDocuments(
        collection,
        ids.slice(k, k + batchSize),
        embeddings.slice(k, k + batchSize),
        englishChunks.slice(k, k + batchSize),
        metadatas.slice(k, k + batchSize)
    );
}
console.log(`Documents ingested successfully! (${chunks.length} dual-representation chunks)`);