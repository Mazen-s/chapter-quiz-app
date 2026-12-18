# Test bank quiz

A website that reads a multiple-choice test bank PDF and turns it into a quiz. It runs entirely in the browser: no server, no build step, and the PDF is never uploaded.

## Put it on GitHub Pages

1. Create a new repository on GitHub.
2. Choose **Add file > Upload files** and drag in everything from this folder, including the `lib` folder. Commit.
3. Open **Settings > Pages**. Under **Build and deployment**, set the source to **Deploy from a branch**, pick `main` and `/ (root)`, and save.
4. After a minute or two the site is at `https://YOUR-USERNAME.github.io/YOUR-REPOSITORY/`.

Keep the test bank PDFs out of the repository. They are copyrighted, and GitHub Pages sites are normally public. Add them on the page instead.

## Use it

1. Choose or drop one or more PDFs. They are remembered in that browser.
2. Pick practice or exam mode, the number of questions, difficulty and topics.
3. Answer by clicking, or press `A` to `E`. The left and right arrow keys move between questions.

Questions you miss are remembered, so you can take a quiz of only those.

## PDFs it can read

Numbered questions (`1.`) with lettered options (`A.`), and an answer key in one of these forms:

- the correct letter in bold, as in McGraw-Hill test banks
- a line such as `Answer: B`
- a list at the end such as `12. B`

Scanned PDFs need text recognition (OCR) first.

## Run it on your computer

    python3 -m http.server

Then open http://localhost:8000. Opening `index.html` directly from a folder does not work, because browsers block it.

## Files

| File | What it does |
| --- | --- |
| `index.html`, `style.css` | Page and styling |
| `app.js` | Setup, quiz and results |
| `parser.js` | Turns the PDF into questions |
| `lib/` | [PDF.js](https://mozilla.github.io/pdf.js/) 4.10.38 by Mozilla, Apache 2.0 licence |
