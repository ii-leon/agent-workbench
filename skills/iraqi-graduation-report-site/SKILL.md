---
name: iraqi-graduation-report-site
description: Build a complete Iraqi-ministry-compliant graduation report website (five chapters, official front matter, PDF-computed index page numbers) in the established Arabic design with in-page editing, editable charts and A4 print. Verified against the 2021 general guide, the 2023/2024 medical revision and the University of Anbar guide.
---
# Iraqi graduation report site

Use when the user asks to build a تقرير مشروع تخرّج in Iraqi format, asks "حسب الدليل" about structure/format/numbering, requests new report sections (آية، إهداء، شكر، مستخلص، فهارس), or wants to edit/extend the existing report site. Chat stays Arabic; UI button labels stay English (Edit / Save / Reset / Print / Contents).

## Source of truth (all fully opened, downloaded and text-extracted — do not re-derive; extracted texts are in the project research/ folder for quick grep)

1. **Official general guide (CANONICAL — this project follows it):** "دليل منهجية رسائل الماجستير وأطروحات الدكتوراه للدراسات العلمية" — Ministry of Higher Education / University of Baghdad, Order 6/8/977, 2021-12-08, 24 pages (research/guide.txt):
https://ihcoedu.uobaghdad.edu.iq/wp-content/uploads/sites/27/2022/06/%D8%AF%D9%84%D9%8A%D9%84-%D9%85%D9%86%D9%87%D8%AC%D9%8A%D8%A9-%D8%B1%D8%B3%D8%A7%D8%A6%D9%84-%D8%A7%D9%84%D9%85%D8%A7%D8%AC%D8%B3%D8%AA%D9%8A%D8%B1-%D9%88-%D8%A7%D8%B7%D8%A7%D8%B1%D9%8A%D8%AD-%D8%A7%D9%84%D8%AF%D9%83%D8%AA%D9%88%D8%B1%D8%A7%D9%87-%D9%84%D9%84%D8%AF%D8%B1%D8%A7%D8%B3%D8%A7%D8%AA-%D8%A7%D9%84%D8%B9%D9%84%D9%8A%D8%A7.pdf
Download with python + pypdf (Arabic text extracts fine from this PDF).

2. **2023/2024 revised medical edition (19 pages, research/guide2024_fixed.txt):** "دليل منهجية رسائل الماجستير وأطاريح الدكتوراه للتخصصات الطبية" — College of Pharmacy/University of Baghdad, first edition 2023 (same Order 6/8/975/977):
https://copharm.uobaghdad.edu.iq/wp-content/uploads/sites/6/2023/12/%D8%AF%D9%84%D9%8A%D9%84-%D9%85%D9%86%D9%87%D8%AC%D9%8A%D8%A9-%D9%83%D8%AA%D8%A7%D8%A8%D8%A9-%D8%A7%D9%84%D8%B1%D8%B3%D8%A7%D8%A6%D9%84-%D9%88%D8%A7%D9%84%D8%A7%D8%B7%D8%A7%D8%B1%D9%8A%D8%AD%D9%86%D9%87%D8%A7%D8%A6%D9%8A.pdf
NOTE: its text layer is RTL-mirrored — reverse each line (s[::-1]) after extraction before reading.

3. **University of Anbar guide (17 pages, research/anbar.txt):** https://www.uoanbar.edu.iq/catalog/file/Scientific%20Guide%20AR.pdf (differs: margins 4/3/2.5cm, page numbers bottom-center, Roman i,ii,iii for preliminary pages, Times New Roman also for Arabic, title page printed on the maroon binding, chapter title pages 20pt, references numbered by first appearance, abstract ≤400 words MSc / ≤1000 PhD).

4. **Graduation-project instructions (college-level, 2 pages, research/tkharuj.txt):** College of Pharmacy/University of Baghdad: max 22 pages, Times New Roman, title 16/body 14, 1.5 spacing, ≤33 references (≥12 recent), supervisor grade share 22% + committee 52%.

### Institution context (THIS USER — verified 2026-11)
User studies at **Al-Furat Al-Awsat Technical University (جامعة الفرات الأوسط التقنية) — College of Polytechnic Samawa (كلية البوليتكنك السماوة, ex المعهد التقني السماوة) — Oil and Gas Refining Dept (قسم تكرير النفط والغاز)**. Verified official pages: isa.atu.edu.iq (college; dept page_id=11564; graduation-projects pages page_id=22371/19992/21609) and atu.edu.iq. Findings: the official ATU student guide (Dalel_24_25.pdf, 95 pp, atu.edu.iq/wp-content/uploads/2024/08/Dalel_24_25.pdf) is admission-only — NO thesis/graduation-report formatting rules in it. The only ATU graduation-project-writing instructions found (cnj.atu.edu.iq/archives/6470, "تعليمات كتابة مشروع التخرج للمرحلة الرابعة", 2021) is **broken and unarchived** (live link 404s; Wayback shows only the text "Link to instructions", no PDF). me.uotechnology.edu.iq's Instructions PDF is Cloudflare-403. Therefore:
- The **2021 general Baghdad guide stays the canonical structure/format source** for this user's report; the technical-university context (technical diploma/B.Sc. engineering project, ~25-30 printed pages, Times New Roman 14, 1.5 spacing, ≤30-33 refs) follows the college-level conventions already verified in tkharuj.txt and the Anbar guide.
- If the user supplies the department's own instructions (many ATU departments hand out a Word template), defer to it and document the delta in the final summary.
- Do NOT invent a specific ATU "بحوث التخرج دليل" number/URL that was never read.

### Version differences (verified by full text comparison, 2026-11)
- Cover: 2021 silent on color; **2024: thick hard cover, maroon, letters in GOLD**.
- Title page: 2021 = university logo top-left (Arabic) / top-right (English), authorities opposite; **2024 also places a college logo in the middle of the page**.
- Verse: 2021 "على وفق الرسم القرآني"; **2024 adds "مع ذكر اسم السورة ورقم الآية"**.
- Abbreviations: 2024 explicitly "تُرتب أبجديًا" (alphabetical).
- Arabic abstract numbering: 2021 = letters أ، ب، ت top-left corner; **2024 = Hindi numerals (١،٢،٣) in the bottom-center**.
- References style: 2021 = **Harvard**; 2024 medical = **Vancouver**; Anbar = Arabic numerals by order of first appearance. Document the choice per user's institution.
- Page limits: 2021 = ≤75 diploma / ≤150 MSc / ≤200 PhD; 2024 = MSc 100–150 / PhD 150–200 with **appendices NOT counted**.
- Literature review share: **2024: 25–30% of total length** (intro stays 5–7%).
- Discussion (2024): add "مواطن القوة والضعف في النتائج"; recommendations must be written in the student's own style, never quoted from other theses.
- Chapter order (2024 medical only): Introduction → Ch1 Literature Review → Ch2 Methodology → Ch3 Results → Ch4 Discussion, Conclusions & Recommendations (English-language layout; the general 2021 five-chapter order below stays canonical for this project).

### Structure order (guide items 1–18, canonical 2021)
1 hard cover -> 2 **blank page after front cover AND after back cover** -> 3 title page -> 4 Qur'anic verse (optional) -> 5 supervisor certification -> 6 committee/dean certification -> 7 dedication (optional) -> 8 acknowledgments -> 9 abstract (المستخلص) -> 10 contents -> 11 list of figures -> 12 list of tables -> 13 list of abbreviations -> 14 chapters (1 المقدمة، 2 استعراض المراجع، 3 منهجية البحث، 4 النتائج والمناقشة، 5 الاستنتاجات والتوصيات) -> 15 references -> 16 appendices -> 17 English abstract -> 18 English title page.
Items 5–6 exist only after the discussion — never add them without asking (this user declined them).

### Title page and logo (verbatim rule)
Arabic: **university logo top-LEFT**, opposite it (top-right): جمهورية العراق + ministry + university + college + department lines (14pt bold). English: logo top-RIGHT, authorities top-LEFT. Then title (24pt bold), degree statement (14pt bold, template wording: "تقرير مقدَّم إلى مجلس كلية ... / جامعة ...، وهو جزء من متطلبات نيل درجة ..."), student names, supervisor with exact title, month/year. Logo size 3.5x3.5 cm. Optional 2024 extras (offer, don't force): college logo centered; gold letters on the maroon cover.

### Numbering (rule10)
- Arabic numerals 1,2,3... **starting from المقدمة to the end of references**, printed in the **top-left corner** of Arabic pages (.corner-num uses inset-inline-end because RTL start is right).
- NEVER number: title pages (Ar/En), verse, dedication, the two certification pages.
- The guide's text forbids Latin numerals (I,II,III,IV) on the English abstract and the four index pages — do not badge them.
- Arabic abstract pages: 2021 = أ، ب، ت in the top-left corner; 2024 medical = Hindi digits bottom-center — keep the 2021 rule for this project, flag the 2024 alternative.
- Rule11: running header (page number + chapter title) on every sheet — impossible in browser CSS; tell the user to enable Chrome "Headers and footers" instead.
- Rule12 (offer it): chapter separator pages with chapter number and title at 36pt.

### Index rules (items 9–12): all four lists require "مع أرقام صفحاتها"
- Contents lists **every heading in the report**; unnumbered pages show `—`; the Arabic abstract shows `أ`.
- Figures/tables lists: one row per caption with its printed page number.
- Abbreviations: the **first page where each abbreviation actually appears** (skip the abbreviations list's own page, found by the last occurrence of `المختصرات`); sort the list alphabetically (2024).
- Row anatomy: label — dotted leader — page number at the end side (flex .row with .leader + .pg-num).

### Formatting
A4, one-sided; **binding margin 4 cm on the right (RTL) + 2 cm elsewhere**: @page{size:A4;margin:20mm 40mm 20mm 20mm}; no frames around the page; body14/headings16 bold per guide (our site keeps Amiri12pt for readability — document any deviation); chapter start on its own page; max 4 heading levels (2, 2.1, 2.1.1, 2.1.1.1); page limits75/150/200 (diploma/MSc/PhD). Abstract <=350 words, one paragraph, four elements (problem+objectives, methodology, results, conclusions), keywords 3–5. Dedication 2–6 lines. Acknowledgments thank only real contributors, supervisor first with the exact title used on the title page. Chapter guidance: intro 5–7% of the report with subsections (overview, background, problem statement, research questions 3–6, objectives 3–6, significance, scope, outline); captions 12pt bold **below figures / above tables**; figures+tables numbered independently per chapter (1-1, 1-2, 2-1 …); no photos of persons (2024: unless scientifically necessary, then written consent + obscured faces).

## The site blueprint (exemplar workspace: index.html + style.css + app.js + assets/ + backup/)

Implemented order: hero cover (masthead logos + log-scale sulfur gauge) -> cover card (team + supervisor) -> blank-1 -> titlepage -> verse -> dedication -> thanks -> abstract -> contents -> figures -> tables -> abbrevs -> ch1..ch5 -> refs -> app-a/b/c -> abstract-en -> titlepage-en -> footer -> blank-end.
- Every editable block carries a unique data-ed="..." (100+ anchors); Edit flips contenteditable on all, Save stores {data-ed: innerHTML} to localStorage (key sulfur-report-v1), Reset clears it. Verify uniqueness: grep -o 'data-ed="[^"]*"' index.html | sort | uniq -d must print nothing.
- Sidebar TOC (ol.toc-list) with hash links; IntersectionObserver toggles .is-active. Keep it mirrored when adding sections.
- Tables .data drive the three SVG charts: .chart[data-chart="bar|line"][data-source="<table id>"][data-cols="1"]; parser strips non-numerics (handles 1,021); y-axis title = ths[cols[0]] (the cols[0]+1 version was an off-by-one bug — do not reintroduce). Re-render debounced 450ms on input inside tables; after restoring from localStorage re-render too.
- Blank pages: .blank-page with print break-before:page, border:none, .blank-note display:none => a truly empty sheet. Title pages: hide their chapter-head in print (#titlepage .chapter-head{display:none}) so content fits ONE sheet even on Letter; .tp-name font-size:24pt in print.
- Type/palette: Amiri body (18px/1.95 screen) + IBM Plex Sans Arabic for UI/tables/headings; paper #F3F5F4 with a 28px grid texture, ink #15191C, petrol #173339, petrol-2 #2B626B, sulfur #E8C31C, rule #DBE0E0. Chapter head = 2px ink top rule + label + centered 24pt h2 in print; light ghost numeral; .corner-num absolute at the page-corner side.
- Self-hosted images in assets/ (validate status + content-type + byte size before saving): ministry symbol PNG + wordmark SVG, university emblem PNG. Masthead uses justify-content:space-between (ministry right, university left in RTL); title pages use .tp-top with the authorities block opposite the logo (guide rule above). No white plates behind transparent logos.

## Page-number pipeline (MANDATORY after any edit that changes pagination)

Index numbers come from the rendered print PDF — never guessed:
1. Inject invisible markers at build time: <i class="pg-anchor">[[X001]]</i> as the last child of each target heading/caption; CSS: @media screen{.pg-anchor{display:none}} and @media print{.pg-anchor{color:#fff;font-size:6pt}} (white glyphs still land in the PDF content stream).
2. Generate the PDF with Playwright page.pdf({format:'A4', printBackground:true}) from a file:// URL (the gateway needs the user's cookies; the local file works) after networkidle + 2500ms.
3. Map with pypdf: ASCII [[X###]] markers extract reliably. Arabic extraction is unreliable — word order inside lines is reversed and words are double-spaced; therefore match single words or normalize with re.sub(r'\s+',' ') and never depend on phrase order (multi-word Arabic probes silently fail).
4. Fill: li[data-target] -> .pg-num; span.corner-num[data-mark] -> corner value; abbreviations -> first page matching r'\bTOKEN\b' excluding the list's own page (find that page as the LAST page containing المختصرات).
5. Sanity: contents body entries strictly ascending; page2 and the last page have extract_text() == ''; all markers mapped (e.g. 60/60); record total page count. Corner numbers for chapters = their own h2 marker page.
Temp scripts (mkpdf.cjs and fill scripts) are one-off: delete them after each run.

## Source policy (hard user rule)

Cite only sources whose full content was opened and read (web_fetch, or PDF extracted with pypdf). Blocked/403/CAPTCHA sources and activated-carbon-era citations get deleted — the user refuses any source that exists but "does not write about" the claim attached to it. Current verified set: Wikipedia ULSD, eCFR 40 CFR 1090.305, Wikipedia EN590, IMO 2020, Oil Load (Iraq diesel grades), Nature Scientific Reports 2022 organoclay, CET 2023 bentonite review PDF, Al-Nahrain NJES 2018 Na-bentonite PDF, JPRS Basra diesel + activated bentonite, Turkish Journal of Earth Sciences Zarloukh Iraqi deposit PDF, Petromeen (Iraqi bentonite producer), CTF bentonite guide, ASTM D4294/D5453 — plus the guide PDFs above (research/guide.txt, guide2024_fixed.txt, anbar.txt, tkharuj.txt, atu_dalel_2425.txt). The ATU graduation-project instructions page (cnj.atu.edu.iq/archives/6470) and uotechnology's PDF are NOT citable — broken/403, never read. Every in-text <a class="ref" href="#ref-N">[N]</a> must resolve: used refs == defined refs.

## Workflow

1. Before any big transformation: full backup copy (backup/ with html+css+js+assets). It has already recovered a botched bulk-edit once.
2. Ask structural/material choices with one ask_user card (mark the best default), restate the answer, then continue without re-asking. Skips are a decision too. If the user's institution is not Baghdad/general science, offer the version choice (2021 general / 2024 medical / Anbar) and the references style (Harvard / Vancouver / numbered-by-appearance) before building.
3. Edit HTML with exact-match strings read from the file; bs4 re-serialization strips indentation, so re-grep before any edit_file. After bulk scripts run: check failures list, leftover-word scan, data-ed duplicates, and anchor integrity (hrefs subset of ids).
4. Verify: browser audit (console 0, images 0 broken/0 missing alt, desktop and 390px overflow 0), regenerate the PDF, eyeball key pages as images (cover, title page, one index, one chapter, one figure, print mode), then browser cleanup_screenshots and delete temp scripts.
5. Tell the user: enable Chrome "Headers and footers" so printed page numbers match the indexes; offer to recompute index numbers after major edits (the pipeline above, seconds); the backup folder path; any deviation from the guide (fonts, running headers, separator pages, and which guide version + references style was applied).
