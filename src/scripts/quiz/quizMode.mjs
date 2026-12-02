// Track C: Quiz mode. Questions from quiz.json about the organ on screen: "find it" (click the
// structure on the model), "name it" (a structure is highlighted, pick its name) and multiple
// choice. Score, progress and missed questions are saved on the device (progress.mjs).
// While the quiz is open it takes the Learn panel's place (left column, or bottom sheet on phones).
import '../../styles/quiz.css';
import { getLanguage, onLanguageChange, localized } from '../learn/language.mjs';
import { availableQuestions, createSession, SESSION_LENGTH } from './quizEngine.mjs';
import { createProgress } from './progress.mjs';

const QUIZ_URL = 'assets/data/quiz.json';

const TEXT = {
  en: {
    region: 'Quiz',
    title: 'Quiz',
    close: 'Close the quiz',
    types: 'Question type',
    typeNames: { '': 'Mixed', 'find-it': 'Find it', 'name-it': 'Name it', mcq: 'Questions' },
    progress: (n, total) => `Question ${n} of ${total}`,
    correctCount: (n) => `${n} correct`,
    findHint: 'Click or tap the structure on the model. You can turn and zoom first.',
    nameHint: 'The structure is highlighted on the model.',
    check: 'Check',
    skip: 'Skip',
    showMe: 'Show me',
    next: 'Next question',
    results: 'See the results',
    right: 'Correct',
    wrong: (name) => (name ? `Not quite. The answer is: ${name}` : 'Not quite'),
    tapped: (name) => `You tapped: ${name}.`,
    loading: 'Loading the questions…',
    failed: 'The questions could not be loaded.',
    none: 'No questions of this type for this organ yet.',
    doneTitle: (score, total) =>
      score === total ? 'Perfect!' : score >= total / 2 ? 'Well done' : 'Keep going',
    best: (b, of) => `Your best: ${b} / ${of}`,
    newBest: 'New best score!',
    review: (n) => `To review (${n})`,
    retryMissed: (n) => (n === 1 ? 'Retry the one I missed' : `Retry the ${n} I missed`),
    newQuiz: 'New quiz',
    saved: 'Progress is saved on this device.',
    answerWas: (text) => `Answer: ${text}`,
  },
  fr: {
    region: 'Quiz',
    title: 'Quiz',
    close: 'Fermer le quiz',
    types: 'Type de question',
    typeNames: { '': 'Mélange', 'find-it': 'Trouver', 'name-it': 'Nommer', mcq: 'Questions' },
    progress: (n, total) => `Question ${n} sur ${total}`,
    correctCount: (n) => `${n} juste${n > 1 ? 's' : ''}`,
    findHint: 'Cliquez ou touchez la structure sur le modèle. Vous pouvez tourner et zoomer avant.',
    nameHint: 'La structure est en surbrillance sur le modèle.',
    check: 'Valider',
    skip: 'Passer',
    showMe: 'Montrer',
    next: 'Question suivante',
    results: 'Voir les résultats',
    right: 'Bonne réponse',
    wrong: (name) => (name ? `Pas tout à fait. La réponse : ${name}` : 'Pas tout à fait'),
    tapped: (name) => `Vous avez touché : ${name}.`,
    loading: 'Chargement des questions…',
    failed: "Les questions n'ont pas pu être chargées.",
    none: 'Pas encore de questions de ce type pour cet organe.',
    doneTitle: (score, total) =>
      score === total ? 'Parfait !' : score >= total / 2 ? 'Bien joué' : 'Continuez',
    best: (b, of) => `Votre meilleur score : ${b} / ${of}`,
    newBest: 'Nouveau record !',
    review: (n) => `À revoir (${n})`,
    retryMissed: (n) => (n === 1 ? 'Refaire celle que j’ai ratée' : `Refaire les ${n} ratées`),
    newQuiz: 'Nouveau quiz',
    saved: 'La progression est enregistrée sur cet appareil.',
    answerWas: (text) => `Réponse : ${text}`,
  },
};

const TYPE_FILTERS = ['', 'find-it', 'name-it', 'mcq']; // '' = mixed

const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};

const button = (className, text) => {
  const b = el('button', className, text);
  b.type = 'button';
  return b;
};

/**
 * @param {Awaited<ReturnType<typeof import('../render/index.mjs').createViewer>>} viewer
 * @param {Record<string, object>} meta organs.json indexed by id
 * @param {{ onClose?: () => void, loadQuestions?: () => Promise<object[]>, progress?: ReturnType<typeof createProgress> }} [options]
 * @returns {{ open(): void, close(): void, isOpen(): boolean }}
 */
export function createQuiz(viewer, meta = {}, options = {}) {
  const {
    onClose,
    loadQuestions = async () => (await fetch(QUIZ_URL)).json(),
    progress = createProgress(),
  } = options;

  const panel = el('section', 'quiz-panel');
  panel.id = 'quiz-panel';
  panel.hidden = true;
  const body = el('div', 'quiz-body');
  panel.append(body);
  document.body.append(panel);

  let bank = null; // quiz.json once loaded
  let loadError = false;
  let open = false;
  let type = '';
  let session = null;
  let picked = null; // the choice selected before "Check" (name-it, mcq)
  let feedback = null; // { correct, given } after an answer
  let lastRecord = null; // { newBest } when the session ended
  let retrying = false; // a session of missed questions only: does not count for the best score
  let selfSelect = false; // true while the quiz itself changes the selection
  let labelsWereOn = false;

  const nameOf = (id, lang) => localized(meta[id]?.name, lang) || id;
  const organ = () => viewer.getModelId?.() ?? null;

  /** Changes the selection without it counting as the user's answer. */
  function select(id) {
    selfSelect = true;
    try {
      viewer.select(id);
    } finally {
      selfSelect = false;
    }
  }

  /** Highlights a structure, turning its layer on if needed, and moves the camera to it. */
  function show(id) {
    const system = meta[id]?.system;
    if (system && viewer.systems().includes(system) && !viewer.isSystemVisible(system)) {
      viewer.setSystemVisible(system, true);
    }
    select(id);
    viewer.flyTo(id);
  }

  function start(ids = null) {
    retrying = Boolean(ids);
    const questions = availableQuestions(bank, meta, { organ: organ(), type: type || null, ids });
    session = questions.length ? createSession(questions, { length: SESSION_LENGTH }) : null;
    picked = null;
    feedback = null;
    lastRecord = null;
    if (viewer.getIsolated()) viewer.isolate(null); // every structure must be findable
    prepareQuestion();
    render();
  }

  // Puts the model in the state the question needs.
  function prepareQuestion() {
    const q = session?.current();
    if (!q) return select(null);
    if (q.type === 'name-it') show(q.organId);
    else select(null); // find-it: nothing highlighted; mcq: a highlight could give the answer away
  }

  function answer(given) {
    const result = session.answer(given, meta);
    if (!result) return;
    feedback = { correct: result.correct, given };
    const q = session.current();
    // Show the right structure on the model after a find-it or name-it answer.
    if (q.type !== 'mcq') show(q.type === 'find-it' ? q.answer : q.organId);
    render();
  }

  function next() {
    if (!session) return;
    if (session.answered()) session.next();
    else session.skip();
    picked = null;
    feedback = null;
    if (session.finished) {
      lastRecord = progress.record(organ(), {
        score: session.score,
        total: session.length,
        missed: session.missed().map((q) => q.id),
        countsForBest: !retrying,
      });
      select(null);
    } else {
      prepareQuestion();
    }
    render();
  }

  // ---- What the user clicks on the model ----
  viewer.onSelect((id) => {
    if (!open || selfSelect || !session || session.finished) return;
    const q = session.current();
    if (q.type === 'find-it' && !session.answered()) {
      if (id) answer(id);
    } else if (q.type === 'name-it' && !session.answered() && id !== q.organId) {
      // Keep the asked structure highlighted: the question is about it.
      select(q.organId);
    }
  });

  // ---- Screens ----
  function header(t) {
    const top = el('div', 'quiz-top');
    const titles = el('div', 'quiz-titles');
    const organName = organ() ? nameOf(organ(), getLanguage()) : '';
    titles.append(el('span', 'quiz-kicker', organName ? `${t.title} · ${organName}` : t.title));
    const close = button('quiz-close', '×');
    close.setAttribute('aria-label', t.close);
    close.addEventListener('click', () => closeQuiz());
    top.append(titles, close);

    const tabs = el('div', 'quiz-tabs');
    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', t.types);
    for (const f of TYPE_FILTERS) {
      const b = button('quiz-tab', t.typeNames[f]);
      b.setAttribute('aria-pressed', String(f === type));
      b.addEventListener('click', () => {
        if (f === type) return;
        type = f;
        start();
      });
      tabs.append(b);
    }
    return [top, tabs];
  }

  function progressBar(t) {
    const wrap = el('div', 'quiz-progress');
    const line = el('div', 'quiz-progress-line');
    line.append(
      el('span', null, t.progress(Math.min(session.index + 1, session.length), session.length)),
      el('span', null, t.correctCount(session.score)),
    );
    const bar = el('div', 'quiz-bar');
    bar.setAttribute('role', 'progressbar');
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', String(session.length));
    bar.setAttribute('aria-valuenow', String(session.index));
    const fill = el('div', 'quiz-bar-fill');
    fill.style.width = `${(session.index / session.length) * 100}%`;
    bar.append(fill);
    wrap.append(line, bar);
    return wrap;
  }

  function choiceLabel(q, choice, lang) {
    return q.type === 'name-it' ? nameOf(choice, lang) : localized(choice, lang);
  }

  function questionCard(q, t, lang) {
    const card = el('div', 'quiz-card');
    card.append(el('p', 'quiz-prompt', localized(q.prompt, lang)));
    if (q.type === 'find-it') {
      card.append(el('p', 'quiz-hint', t.findHint));
      return card;
    }
    if (q.type === 'name-it') card.append(el('p', 'quiz-hint', t.nameHint));
    const list = el('div', 'quiz-choices');
    list.setAttribute('role', 'radiogroup');
    q.choices.forEach((choice, i) => {
      const value = q.type === 'mcq' ? i : choice;
      const b = button('quiz-choice');
      b.setAttribute('role', 'radio');
      const isPicked = feedback ? feedback.given === value : picked === value;
      b.setAttribute('aria-checked', String(isPicked));
      if (feedback) {
        b.disabled = true;
        if (value === q.answer) b.classList.add('is-right');
        else if (isPicked) b.classList.add('is-wrong');
      }
      const mark = el(
        'span',
        'quiz-mark',
        feedback ? (value === q.answer ? '✓' : isPicked ? '✕' : '') : '',
      );
      mark.setAttribute('aria-hidden', 'true');
      b.append(mark, el('span', 'quiz-choice-text', choiceLabel(q, choice, lang)));
      b.addEventListener('click', () => {
        if (feedback) return;
        picked = value;
        render();
      });
      list.append(b);
    });
    card.append(list);
    return card;
  }

  function feedbackCard(q, t, lang) {
    const box = el('div', `quiz-feedback ${feedback.correct ? 'is-right' : 'is-wrong'}`);
    box.setAttribute('role', 'status');
    const rightName =
      q.type === 'mcq'
        ? localized(q.choices[q.answer], lang)
        : nameOf(q.type === 'find-it' ? q.answer : q.organId, lang);
    const title = el('strong', 'quiz-feedback-title');
    title.append(
      el('span', 'quiz-mark', feedback.correct ? '✓' : '✕'),
      feedback.correct ? t.right : t.wrong(q.type === 'mcq' ? '' : rightName),
    );
    box.append(title);
    if (!feedback.correct && q.type === 'find-it' && feedback.given) {
      box.append(el('p', 'quiz-feedback-text', t.tapped(nameOf(feedback.given, lang))));
    }
    box.append(el('p', 'quiz-feedback-text', localized(q.explanation, lang)));
    return box;
  }

  function questionScreen(t, lang) {
    const q = session.current();
    const out = [progressBar(t), questionCard(q, t, lang)];
    if (feedback) out.push(feedbackCard(q, t, lang));

    const actions = el('div', 'quiz-actions');
    if (feedback) {
      const go = button('quiz-primary', session.index + 1 >= session.length ? t.results : t.next);
      go.addEventListener('click', next);
      actions.append(go);
    } else {
      const skip = button('quiz-secondary', t.skip);
      skip.addEventListener('click', next);
      actions.append(skip);
      if (q.type === 'find-it') {
        const showMe = button('quiz-secondary quiz-grow', t.showMe);
        showMe.addEventListener('click', () => answer(null)); // counts as missed, shows the answer
        actions.append(showMe);
      } else {
        const check = button('quiz-primary', t.check);
        check.disabled = picked === null;
        check.addEventListener('click', () => picked !== null && answer(picked));
        actions.append(check);
      }
    }
    out.push(actions);
    return out;
  }

  function resultsScreen(t, lang) {
    const score = session.score;
    const total = session.length;
    const saved = progress.get(organ());
    const head = el('div', 'quiz-card quiz-score');
    const big = el('div', 'quiz-score-big', String(score));
    big.append(el('span', 'quiz-score-of', ` / ${total}`));
    head.append(big, el('h2', 'quiz-score-title', t.doneTitle(score, total)));
    if (lastRecord?.newBest) head.append(el('p', 'quiz-hint', t.newBest));
    else if (saved.best !== null)
      head.append(el('p', 'quiz-hint', t.best(saved.best, saved.bestOf)));

    const types = el('div', 'quiz-card quiz-types');
    for (const [name, { right, total: n }] of Object.entries(session.byType())) {
      const row = el('div', 'quiz-type-row');
      const line = el('div', 'quiz-progress-line');
      line.append(el('span', null, t.typeNames[name]), el('span', null, `${right} / ${n}`));
      const bar = el('div', 'quiz-bar');
      const fill = el('div', 'quiz-bar-fill');
      fill.style.width = `${(right / n) * 100}%`;
      bar.append(fill);
      row.append(line, bar);
      types.append(row);
    }

    const out = [head, types];
    const missed = session.missed();
    if (missed.length) {
      const review = el('div', 'quiz-review');
      review.append(el('h3', 'quiz-label', t.review(missed.length)));
      for (const q of missed) {
        const item = el('div', 'quiz-review-item');
        item.append(el('span', null, localized(q.prompt, lang)));
        const answerText =
          q.type === 'mcq'
            ? localized(q.choices[q.answer], lang)
            : nameOf(q.type === 'find-it' ? q.answer : q.organId, lang);
        item.append(el('span', 'quiz-hint', t.answerWas(answerText)));
        review.append(item);
      }
      out.push(review);
    }

    const actions = el('div', 'quiz-actions quiz-actions-column');
    if (missed.length) {
      const retry = button('quiz-primary', t.retryMissed(missed.length));
      retry.addEventListener('click', () => start(missed.map((q) => q.id)));
      actions.append(retry);
    }
    const again = button(missed.length ? 'quiz-secondary' : 'quiz-primary', t.newQuiz);
    again.addEventListener('click', () => start());
    actions.append(again);
    out.push(actions);
    return out;
  }

  function render() {
    if (!open) return;
    const lang = getLanguage();
    const t = TEXT[lang];
    panel.setAttribute('aria-label', t.region);
    const children = [...header(t)];
    if (loadError) children.push(el('p', 'quiz-hint', t.failed));
    else if (!bank) children.push(el('p', 'quiz-hint', t.loading));
    else if (!session) children.push(el('p', 'quiz-hint', t.none));
    else if (session.finished) children.push(...resultsScreen(t, lang));
    else children.push(...questionScreen(t, lang));
    children.push(el('p', 'quiz-saved', t.saved));
    body.replaceChildren(...children);
  }

  async function openQuiz() {
    if (open) return;
    open = true;
    panel.hidden = false;
    document.body.classList.add('hav-quiz');
    // Name labels would give the answers away.
    labelsWereOn = viewer.areLabelsOn?.() ?? false;
    if (labelsWereOn) viewer.setLabels(false);
    render();
    if (!bank && !loadError) {
      try {
        const data = await loadQuestions();
        if (!Array.isArray(data)) throw new Error('quiz.json must be an array');
        bank = data;
      } catch (error) {
        console.warn('Quiz questions could not be loaded:', error);
        loadError = true;
      }
    }
    if (open && bank && !session) start();
    else render();
    panel.querySelector('button')?.focus();
  }

  function closeQuiz() {
    if (!open) return;
    open = false;
    panel.hidden = true;
    document.body.classList.remove('hav-quiz');
    select(null);
    if (labelsWereOn) viewer.setLabels(true, { text: (id) => nameOf(id, getLanguage()) });
    onClose?.();
  }

  // Another organ: a new session about it.
  viewer.onModelChange(() => {
    if (open && bank) start();
    else session = null;
  });
  onLanguageChange(render);
  viewer.onARChange((active) => (panel.hidden = active || !open));

  return { open: openQuiz, close: closeQuiz, isOpen: () => open };
}
