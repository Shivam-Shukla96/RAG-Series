import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { localOllama } from "./client.js";
import { getDualContext, getChatParticipants, getPersonaStyleSamples } from "./retriever.js";
import { rewriteToHinglishStream } from "./translator.js";
import { printResponse } from "./helper.js";
import { buildMessage } from "./augmenter.js";
import { MODEL_NAME_LOCAL } from "./config.js";

async function getResponse(query, options = {}) {
  const { personaName = "", styleSamples = [], label = "" } = options;

  // 1. Translate query -> English and retrieve both English meaning + original Hinglish snippets
  const { context, englishQuery } = await getDualContext(query);

  // 2. Build prompt and generate a grounded English reply first
  const message = buildMessage(englishQuery, context, options);
  const draftRes = await localOllama.chat({
    model: MODEL_NAME_LOCAL,
    messages: message,
    options: { temperature: 0.4, num_ctx: 1536, num_predict: 60 }
  });
  const englishDraft = draftRes.message.content.trim();

  // 3. Rewrite the English draft into casual Hinglish matching the persona's texting style
  if (label) process.stdout.write(`${label} > `);
  const stream = await rewriteToHinglishStream(englishDraft, { personaName, styleSamples });

  // 4. Stream the final Hinglish response to the terminal
  const reply = await printResponse(stream);
  console.log("\n");
  return reply;
}

function resolveParticipants(typedName, participants) {
  if (!participants.length) {
    return { userName: typedName || "User", personaName: "" };
  }

  const inputLower = typedName.toLowerCase();
  const matchedIdx = inputLower
    ? participants.findIndex(
        (p) => p.toLowerCase() === inputLower || p.toLowerCase().includes(inputLower)
      )
    : -1;

  if (matchedIdx !== -1) {
    const userName = participants[matchedIdx];
    const personaName = participants.find((_, idx) => idx !== matchedIdx) || "";
    return { userName, personaName };
  }

  return { userName: typedName || "User", personaName: "" };
}

async function start() {
  const cliQuery = process.argv.slice(2).join(" ").trim();
  const defaultPersona = process.env.PERSONA_NAME || "";

  // If a query was passed via command line: node index.js "my query"
  if (cliQuery) {
    console.log(`Query: ${cliQuery}\n`);
    await getResponse(cliQuery, { personaName: defaultPersona });
    return;
  }

  // Detect the two speakers from the ingested chat
  const participants = await getChatParticipants();
  const topTwo = participants.slice(0, 2);

  const rl = readline.createInterface({ input, output });
  // const hint = topTwo.length ? ` (${topTwo.join(" / ")})` : "";
  const typedName = (await rl.question(`\n👤 Who are you? : `)).trim();

  let { userName, personaName } = resolveParticipants(typedName, topTwo);
  if (!personaName) {
    personaName = (await rl.question("💬 Who is the other person you want to chat with?: ")).trim() || defaultPersona;
  }

  const label = personaName || "Chat";
  const styleSamples = await getPersonaStyleSamples(personaName, 6);
  const history = [];

  console.log(`\n💬 You are "${userName}". Now chatting with "${label}"! (Type 'exit' to quit)\n`);

  while (true) {
    const query = await rl.question(`${userName} > `);
    if (!query.trim()) continue;
    if (query.trim().toLowerCase() === "exit" || query.trim().toLowerCase() === "quit") {
      console.log("Goodbye!");
      rl.close();
      break;
    }

    try {
      const reply = await getResponse(query, {
        userName,
        personaName,
        styleSamples,
        label,
        history: history.slice(-10)
      });
      history.push({ role: "user", content: query });
      if (reply) history.push({ role: "assistant", content: reply });
    } catch (err) {
      console.error("\nError generating response:", err.message);
    }
  }
}

start().catch(console.error);
