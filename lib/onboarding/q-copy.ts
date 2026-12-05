// Every word on the public questionnaire, in English and Swedish. Written for someone who did
// not build this and is about to spend 45 minutes with it: no internal vocabulary, no jargon.

import type { QLang } from "./questionnaire";

export interface QCopy {
  docLabel: string;
  forLabel: string;
  subjectLabel: string;
  fromLabel: string;
  subject: string;
  from: string;
  hello: (firstName: string) => string;
  intro1: string;
  intro2: { a: string; strong1: (sections: number, questions: number) => string; b: string; strong2: string; c: string };
  intro3: { strong: string; rest: string };
  methodLabel: string;
  methods: { upload: string; record: string; write: string };
  recommended: string;
  uploadHint: string;
  dropTitle: string;
  dropRest: string;
  dropFormats: string;
  recordHint: string;
  writeHint: string;
  startRecording: string;
  stopRecording: string;
  saving: string;
  micDenied: string;
  uploadFailed: string;
  recordingsTitle: string;
  take: string;
  remove: string;
  questionnaire: string;
  answerPlaceholder: string;
  driveTitle: string;
  driveHint: string;
  driveOpen: string;
  photosTitle: string;
  photosHint: string;
  photosRest: string;
  materialsTitle: string;
  materialsHint: string;
  materialsDrop: string;
  detailsTitle: string;
  name: string;
  email: string;
  website: string;
  progress: (answered: number, total: number, files: number) => string;
  submit: string;
  submitting: string;
  needSomething: string;
  submitError: string;
  doneTitle: string;
  doneLead: string;
  doneNextTitle: string;
  doneSteps: string[];
  alreadyTitle: string;
  alreadyLead: string;
  /** Brand links only: the button to the other language once one is submitted. */
  nextLang: string;
  switchLang: string;
}

export const Q_COPY: Record<QLang, QCopy> = {
  en: {
    docLabel: "Brand Blueprint Questionnaire",
    forLabel: "For",
    subjectLabel: "Subject",
    fromLabel: "From",
    subject: "Brand Blueprint Questionnaire",
    from: "Bjoorn Ventures",
    hello: (n) => `Hello, ${n}.`,
    intro1: "Welcome to your personal onboarding. This questionnaire is the foundation for everything we build together.",
    intro2: {
      a: "Below you'll find ",
      strong1: (s, q) => `${s} sections with ${q} questions`,
      b: ". That's intentionally a lot. We're not building a superficial marketing concept, but a ",
      strong2: "Brand Blueprint",
      c: " based on your real story, values and vision. For that we need depth.",
    },
    intro3: {
      strong: "Plan 30 to 45 minutes",
      rest: ", find a quiet spot, and grab a coffee. The more honest and detailed your answers, the stronger your concept. Superficial answers lead to superficial results. At the end: answer all questions and submit.",
    },
    methodLabel: "Choose your answer method",
    methods: { upload: "Upload file", record: "Record directly", write: "Write" },
    recommended: "Recommended",
    uploadHint: "Open the voice memo app on your phone, go through the questions below in order and just talk. One long recording or one per section, both work. Then drop the file here.",
    dropTitle: "Select file",
    dropRest: " or drag here",
    dropFormats: "MP3, M4A, WAV, OGG, WebM (max. 100 MB)",
    recordHint: "Record straight in the browser. Read a section, press record, talk, press stop. One take per section keeps it easy.",
    writeHint: "Answer under each question below. Short and honest beats long and polished.",
    startRecording: "Start recording",
    stopRecording: "Stop",
    saving: "Saving…",
    micDenied: "Microphone access was blocked. Allow it in your browser and try again.",
    uploadFailed: "The upload failed. Check your connection and try again.",
    recordingsTitle: "Your recordings",
    take: "Take",
    remove: "Remove",
    questionnaire: "Questionnaire",
    answerPlaceholder: "Your answer…",
    driveTitle: "Your Drive folder",
    driveHint: "A lot of photos, videos or big files? Drop everything in your Google Drive folder instead: Photos of you, Brand material, Documents. No Google account needed, anyone with the link can add files.",
    driveOpen: "Open your Drive folder",
    photosTitle: "Photos of you",
    photosHint: "10 to 30 photos straight from the camera or phone: you at work, on the move, at home, in different light. No filters, no crops. This is what your brand will be built on.",
    photosRest: "or drop photos here",
    materialsTitle: "Materials (optional)",
    materialsHint: "Brand guidelines, logo files, screenshots of your current carousels, reels and profile, testimonials, pitch decks. Anything that shows who you are and what you post today.",
    materialsDrop: "Drop files here",
    detailsTitle: "Your details",
    name: "Name",
    email: "Email",
    website: "Website",
    progress: (a, t, f) => `${a} of ${t} answered in writing · ${f} audio file${f === 1 ? "" : "s"}`,
    submit: "Submit questionnaire",
    submitting: "Submitting…",
    needSomething: "Add at least one recording, one uploaded file or a few written answers before submitting.",
    submitError: "Something went wrong. Your answers are saved in this browser, try again in a moment.",
    doneTitle: "We've received everything.",
    doneLead: "Thank you for taking the time. This gives us exactly what we need to start building your Brand Blueprint.",
    doneNextTitle: "What happens next",
    doneSteps: [
      "We go through your answers and materials.",
      "We map out your brand foundation: story, ideal client, voice and visual direction.",
      "We get on a call to walk through the concept and align on direction.",
      "We start building.",
    ],
    alreadyTitle: "This questionnaire has already been submitted.",
    alreadyLead: "If you want to add something, reply to the message you got this link in.",
    nextLang: "Now answer it in Swedish",
    switchLang: "Svenska",
  },
  sv: {
    docLabel: "Brand Blueprint-frågeformulär",
    forLabel: "Till",
    subjectLabel: "Ämne",
    fromLabel: "Från",
    subject: "Brand Blueprint-frågeformulär",
    from: "Bjoorn Ventures",
    hello: (n) => `Hej, ${n}.`,
    intro1: "Välkommen till din personliga onboarding. Det här frågeformuläret är grunden för allt vi bygger tillsammans.",
    intro2: {
      a: "Nedan hittar du ",
      strong1: (s, q) => `${s} avsnitt med ${q} frågor`,
      b: ". Det är många med flit. Vi bygger inget ytligt marknadsföringskoncept, utan en ",
      strong2: "Brand Blueprint",
      c: " baserad på din riktiga berättelse, dina värderingar och din vision. För det behöver vi djup.",
    },
    intro3: {
      strong: "Räkna med 30 till 45 minuter",
      rest: ", hitta en lugn plats och ta en kaffe. Ju ärligare och mer detaljerade svar, desto starkare koncept. Ytliga svar ger ytliga resultat. Till sist: svara på alla frågor och skicka in.",
    },
    methodLabel: "Välj hur du vill svara",
    methods: { upload: "Ladda upp fil", record: "Spela in direkt", write: "Skriv" },
    recommended: "Rekommenderas",
    uploadHint: "Öppna röstmemo-appen i mobilen, gå igenom frågorna nedan i ordning och prata på. En lång inspelning eller en per avsnitt, båda funkar. Släpp sedan filen här.",
    dropTitle: "Välj fil",
    dropRest: " eller dra hit",
    dropFormats: "MP3, M4A, WAV, OGG, WebM (max 100 MB)",
    recordHint: "Spela in direkt i webbläsaren. Läs ett avsnitt, tryck på spela in, prata, tryck på stopp. En inspelning per avsnitt gör det enkelt.",
    writeHint: "Svara under varje fråga nedan. Kort och ärligt slår långt och polerat.",
    startRecording: "Börja spela in",
    stopRecording: "Stopp",
    saving: "Sparar…",
    micDenied: "Mikrofonen blockerades. Tillåt den i webbläsaren och försök igen.",
    uploadFailed: "Uppladdningen misslyckades. Kolla uppkopplingen och försök igen.",
    recordingsTitle: "Dina inspelningar",
    take: "Inspelning",
    remove: "Ta bort",
    questionnaire: "Frågeformulär",
    answerPlaceholder: "Ditt svar…",
    driveTitle: "Din Drive-mapp",
    driveHint: "Många bilder, videor eller stora filer? Släpp allt i din Google Drive-mapp istället: Bilder på dig, Varumärkesmaterial, Dokument. Inget Google-konto behövs, alla med länken kan lägga till filer.",
    driveOpen: "Öppna din Drive-mapp",
    photosTitle: "Bilder på dig",
    photosHint: "10 till 30 bilder direkt från kameran eller mobilen: du på jobbet, på väg, hemma, i olika ljus. Inga filter, inga beskärningar. Det är det här ditt varumärke byggs på.",
    photosRest: "eller släpp bilder här",
    materialsTitle: "Material (valfritt)",
    materialsHint: "Grafisk profil, logotyper, skärmdumpar på dina nuvarande karuseller, reels och profil, kundomdömen, pitch decks. Allt som visar vem du är och vad du postar idag.",
    materialsDrop: "Släpp filer här",
    detailsTitle: "Dina uppgifter",
    name: "Namn",
    email: "E-post",
    website: "Webbplats",
    progress: (a, t, f) => `${a} av ${t} besvarade i text · ${f} ljudfil${f === 1 ? "" : "er"}`,
    submit: "Skicka in",
    submitting: "Skickar…",
    needSomething: "Lägg till minst en inspelning, en uppladdad fil eller några skrivna svar innan du skickar in.",
    submitError: "Något gick fel. Dina svar är sparade i den här webbläsaren, försök igen om en stund.",
    doneTitle: "Vi har fått allt.",
    doneLead: "Tack för att du tog dig tiden. Det här ger oss exakt det vi behöver för att börja bygga din Brand Blueprint.",
    doneNextTitle: "Vad händer nu",
    doneSteps: [
      "Vi går igenom dina svar och ditt material.",
      "Vi lägger grunden för varumärket: berättelse, idealkund, röst och visuell riktning.",
      "Vi tar ett samtal, går igenom konceptet och enas om riktningen.",
      "Vi börjar bygga.",
    ],
    alreadyTitle: "Det här frågeformuläret är redan inskickat.",
    alreadyLead: "Vill du lägga till något, svara på meddelandet du fick länken i.",
    nextLang: "Svara nu på engelska",
    switchLang: "English",
  },
};
