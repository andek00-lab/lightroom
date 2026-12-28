// V1 cannot isolate a background. Creative Studio has a separate mask tool.
const prefix = "Tryb doprecyzowania v1. ";
const background = /^(?:proszę[ ,]+)?(?:zamień|zmień|podmień|wymień|zastąp|ustaw|usuń|wytnij)\s+(?:samo\s+)?(?:tło|kolor\s+tła)(?=$|[\s.,!?])/iu;

export function conflictingExposure(command) {
  // Different regions (e.g. shadows and highlights) are independent.
  const text = command.trim().toLowerCase().replace(/\s+/g, " ");
  return /^(?:proszę[ ,]+)?(?:rozjaśnij(?: zdjęcie| obraz| kadr)? (?:i|oraz) przyciemnij|przyciemnij(?: zdjęcie| obraz| kadr)? (?:i|oraz) rozjaśnij)(?: (?:zdjęcie|obraz|kadr|jednocześnie|równocześnie|naraz))*[.!?]*$/u.test(text);
}

export function prepareAndyCommand(command) {
  const reason = conflictingExposure(command)
    ? "Przeciwne kierunki ekspozycji tego samego kadru. Zapytaj, który kierunek wybrać."
    : background.test(command.trim())
      ? "Zmiana tła wymaga maski w Creative Studio. Globalne suwaki nie mogą tego wykonać. Zapytaj użytkownika o użycie narzędzia Tło."
      : null;
  if (!reason) return command;
  return prefix + reason + "\nTreść prośby: " + JSON.stringify(command) +
    "\nTwoim zadaniem jest tylko zadanie pytania po polsku. Zwróć JSON z intent, needs_clarification=true, clarification_question zawierającym pytanie, proposed_actions=[] i executed=false. Nie proponuj żadnej akcji.";
}

export function requiresQuestion(prepared) {
  return prepared.startsWith(prefix);
}
