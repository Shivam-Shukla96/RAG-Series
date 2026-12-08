
function buildMessage(englishQuery, context, options = {}) {
    const {
        userName = "User",
        personaName = "",
        history = []
    } = options;

    const whoAmI = personaName
        ? `You are roleplaying as "${personaName}" in a private chat with "${userName}".`
        : `You are roleplaying as the other person chatting with "${userName}".`;

    const prompt = `${whoAmI}
Using the past chat memories below, write a direct, accurate reply to ${userName}'s latest message AS ${personaName || "that person"} in clear English (it will be converted into Hinglish next).

Rules:
- Reply directly in first person ("I") in 1-2 short sentences.
- Base your answer strictly on the facts, opinions, and context in the past chat memories below.
- NEVER repeat or rephrase ${userName}'s question back to them.
- NEVER say "As an AI", "How can I help?", or generic assistant greetings.
- Output ONLY the reply text (no name prefix or timestamp).

Past chat memories:
${context || "(No matching chat memories found)"}`;

    return [
        { role: 'system', content: prompt },
        ...history,
        { role: 'user', content: englishQuery }
    ];
}

export { buildMessage }