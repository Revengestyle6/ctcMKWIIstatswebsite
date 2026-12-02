# Lorenzi table images from the match editor

Research date November 30, 2026. The live checks used fictional names and scores. The legacy renderer produces the familiar Table Bot table. The documented v2 renderer adds styling controls and JSON POST.

## Feasibility

**The legacy PNG integration works.** MKW Table Bot uses an unauthenticated HTTPS GET to `https://gb.hlorenzi.com/table.png?data=<percent-encoded table text>`. The response is the PNG itself. The bot also builds `https://gb.hlorenzi.com/table?data=<percent-encoded table text>` as an edit link. The supplied Alice and Billy example matches the GP example shipped in the standalone editor. A request can use one pipe-delimited score column per race or one per GP. Our serializer decides where the columns begin and end. [Bot endpoint constants](https://github.com/BadWolf1023/MKW-Table-Bot/blob/9bcf3d193e646b3f113570fa4423ee46d86f0863/common.py#L289-L290) · [Lorenzi Table Maker](https://gb.hlorenzi.com/table) · [Deployed editor source](https://gb.hlorenzi.com/.build/main.js)

| Hosted check | Observed result |
| --- | --- |
| Fictitious GP and per-race requests | HTTP 200 with valid PNG bytes in both cases. |
| 10 fictional players and 12 race columns | 1340 × 520 PNG, 184,089 bytes, with a 917-character encoded URL. A name included Unicode. |
| 10 fictional players and 99 race columns | 4820 × 520 PNG, 598,281 bytes, with a 4,710-character encoded URL. This one fixture establishes neither a maximum URL length nor a deployment limit. |
| Cross-origin response | Requests with an `Origin` header did not receive `Access-Control-Allow-Origin`. Tested responses also lacked `Content-Disposition`. |
| Form POST to `/table.png` | HTTP 404. The checked rendering transport is GET. |
| Empty table text | HTTP 200 with an essentially empty PNG. Status and MIME type alone cannot confirm that valid scores rendered. |

The checks verify a currently reachable hosted endpoint. They do not establish published request limits, availability, or guaranteed schema stability.

## What Table Bot does

1. The bot's `war_picture_command` asks `ScoreKeeper.get_war_table_DCS` for the current score text and sorted data. Its normal grouping uses its configured races per column. `byrace` and `race` select a grouping size of one. [Bot command](https://github.com/BadWolf1023/MKW-Table-Bot/blob/9bcf3d193e646b3f113570fa4423ee46d86f0863/commands.py#L2605-L2618)
2. `ScoreKeeper` builds a title, team tag and color lines, player lines with optional flags, pipe-delimited score cells, and penalty rows. The command appends its chosen `#style` and `#graph` directives, encodes the result, and downloads the PNG. If the download fails, the bot invokes a separate backup renderer. [Score serialization](https://github.com/BadWolf1023/MKW-Table-Bot/blob/9bcf3d193e646b3f113570fa4423ee46d86f0863/ScoreKeeper.py#L290-L362) · [Style and graph directives](https://github.com/BadWolf1023/MKW-Table-Bot/blob/9bcf3d193e646b3f113570fa4423ee46d86f0863/TableBot.py#L158-L174) · [Download and fallback](https://github.com/BadWolf1023/MKW-Table-Bot/blob/9bcf3d193e646b3f113570fa4423ee46d86f0863/commands.py#L155-L165)
3. After downloading, Table Bot uses its own image processing to add its AutoTable header and optional Mii footer. It attaches the resulting file to Discord and includes the Lorenzi edit link. Those overlays belong to Table Bot. The native renderer returns Lorenzi's table image. [Bot image and attachment flow](https://github.com/BadWolf1023/MKW-Table-Bot/blob/9bcf3d193e646b3f113570fa4423ee46d86f0863/commands.py#L2622-L2658) · [Image composition](https://github.com/BadWolf1023/MKW-Table-Bot/blob/9bcf3d193e646b3f113570fa4423ee46d86f0863/ImageCombine.py#L287)

## Legacy customization

| Option | Syntax and evidence |
| --- | --- |
| Team labels and colors | `TAG - Full Team Name #RRGGBB`. A tag by itself works. The six-digit hex color changed the default and Dark PNGs. The MKU preset kept its own palette when the fixture's hex color changed. |
| Player flags | Add `[us]`, `[gb]`, or another supported flag after a player's name. The flag endpoint returned 500 codes, some containing underscores. [Official flags page](https://gb.hlorenzi.com/help/flags) · [Flag list endpoint](https://gb.hlorenzi.com/api/v1/flagsGet) |
| Title and date | `#title Fictional Match` and `#date 2024-09-18T16:00:00Z` changed the hosted PNG. Without a supplied date, the renderer used its current day, which displayed December 1 during an evening test on November 30 Eastern time. Include a trusted match date when one exists and verify the displayed day. |
| Style | Omit the directive for the legacy default or use `#style dark` or `#style rank`. Dark changed the output. Rank changed the fixture without explicit hex colors, while explicit colors took precedence. |
| Tournament styles | The current editor offers `mku`, `200l`, `americas`, `euro`, `japan`, `cwl`, `runners`, `mkworlds`, and `copaamerica`. Hosted renders confirmed custom appearances for `mku` and `copaamerica`. These presets can carry existing league assets and palettes. |
| Graph | Omit it for none. `#graph abs` and `#graph diff` changed the PNG and added chart space. Lorenzi's editor labels the difference graph as two-team only. A graph follows exported score columns, so Per GP gives GP checkpoints and Per race gives race checkpoints. |
| Other directives | The deployed editor parser recognizes `#game` and `#mult`. `#game mkwii` selects the Mario Kart Wii preset in the editor, but produced an identical PNG in the tested fixture. The parser stores `#mult` as a rating multiplier. Neither is needed for this image export. |
| Custom logos, fonts, and layouts | Legacy customization uses preset themes and data fields. An unknown style and test `#logo` and `#font` lines left the image unchanged. Table Bot composes its own artwork onto the returned PNG. V2 has a separate style schema. |

Style and text syntax evidence comes from the standalone editor's built-in examples, selectors, and deployed parser and renderer, the bot's preset mapping, and the fictional hosted requests above. [Lorenzi Table Maker](https://gb.hlorenzi.com/table) · [Deployed editor source](https://gb.hlorenzi.com/.build/main.js) · [Table Bot preset mapping](https://github.com/BadWolf1023/MKW-Table-Bot/blob/9bcf3d193e646b3f113570fa4423ee46d86f0863/TableBot.py#L25-L47)

## Documentation we found

- The **GameBoards v2 API Docs** list unauthenticated GET and JSON POST requests for `/table.png` and `/table.svg`, plus `/api/flagsGet`. The image POST accepts table text in `data`, a `resolutionScale` of `1` or `2`, and partial `style` overrides. The v2 documentation covers the `gb2.hlorenzi.com` host. [GameBoards v2 API Docs](https://gb2.hlorenzi.com/apidocs) · [GameBoards v2 home](https://gb2.hlorenzi.com/)
- The Legacy Table Maker provides **Basic**, **FFA**, and **Multi-GP** examples plus Game Preset, Style, and Graph selectors. Its on-page image preview draws to canvas and exports PNG data. [Legacy Table Maker](https://gb.hlorenzi.com/table) · [Deployed editor source](https://gb.hlorenzi.com/.build/main.js)
- Table Maker Help indexes the Flag Codes and screenshot pages. These are JavaScript-rendered routes. [Table Maker Help](https://gb.hlorenzi.com/help/table) · [Flag Codes](https://gb.hlorenzi.com/help/flags) · [Screenshot Help](https://gb.hlorenzi.com/help/screenshot)
- The legacy frontend calls its machine-readable Flags API to build the flags help page. [Legacy Flags API](https://gb.hlorenzi.com/api/v1/flagsGet) · [Deployed editor source](https://gb.hlorenzi.com/.build/main.js)
- Searches scoped to the legacy and v2 sites and Lorenzi's project pages did not locate a published developer reference, OpenAPI schema, or support policy for the legacy rendering route. The PNG request format comes from the bot source and was verified against the live host. The developer's homepage describes Game Boards as using GraphQL, and the legacy web app calls `/api/v1/graphql` for its own app flows. The PNG route works without that interface. [Developer's project list](https://hlorenzi.com/) · [Lorenzi's GitHub profile](https://github.com/hlorenzi) · [Bot endpoint constants](https://github.com/BadWolf1023/MKW-Table-Bot/blob/9bcf3d193e646b3f113570fa4423ee46d86f0863/common.py#L289-L290)
- The legacy site links to the higher-resolution GameBoards v2 Table Maker. Treat v2 as a candidate if its artwork matches community expectations or if POST, SVG, higher resolution, or additional styling matters. The verified Table Bot path uses the legacy renderer. [Legacy Table Maker](https://gb.hlorenzi.com/table) · [GameBoards v2 Table Maker](https://gb2.hlorenzi.com/table) · [Bot endpoint constants](https://github.com/BadWolf1023/MKW-Table-Bot/blob/9bcf3d193e646b3f113570fa4423ee46d86f0863/common.py#L289-L290)

## Documented v2 alternative

The v2 site identifies itself as version 2.27. Open the API Docs in a browser and expand the PNG, SVG, and flags entries to see their request and response types. For a PNG, POST the following JSON to `https://gb2.hlorenzi.com/table.png` with `Content-Type: application/json`. [GameBoards v2 API Docs](https://gb2.hlorenzi.com/apidocs)

```json
{
  "data": "A - Alpha #8099ee (-5)\nFable [us] 15|12|8 (-2)\nMissing player 0|3|0\n\nB - Beta #eea977\nEmber [gb] 10|9|4",
  "resolutionScale": 1,
  "style": {
    "title": "Fictional cup final",
    "showDate": false,
    "useRankingIcons": false,
    "showBkgPolkaDots": false,
    "useForcedColors": true,
    "forcedColor1": "#bbddff",
    "forcedColor2": "#ffccbb"
  }
}
```

| Hosted check | Observed result |
| --- | --- |
| Same GP fixture at `resolutionScale: 1` and `2` | Both returned HTTP 200 PNG. The two sizes were 1154 × 512 and 2308 × 1024. |
| GP fixture with the style above | Custom title, no date, forced colors, smooth backgrounds, and ordinal ranking labels in place of medals. The score was 31–23 after the two penalties and the missing-player award. |
| JSON POST with six per-race columns | HTTP 200 PNG at 2632 × 1024. |
| GET to `/table.svg` | HTTP 200 `image/svg+xml`, 1,094,762 bytes for the tested fixture. |
| GET to `/api/flagsGet` | HTTP 200 JSON with a `flags` array containing 500 codes. |
| Requests with the editor's `Origin` header | The tested responses omitted `Access-Control-Allow-Origin`. A same-origin adapter supports browser downloads. POST also keeps the table text out of the upstream URL. |

The v2 `style` schema additionally documents text colors, ranking palettes, gradients, a header icon, a background image and opacity, up to two team emblems keyed by tag, and font family and weight per text role. Font and image source behavior remains unverified. The sample retained the familiar big score, team tag, and ranking icons in its default style, with different spacing, gradients, and graphics. [GameBoards v2 API Docs](https://gb2.hlorenzi.com/apidocs)

Keep the chosen version's text rules in the serializer. The v2 help uses parenthesized adjustments at the end of player and team lines, as in the request above. Legacy player penalties use negative score terms and team penalties use a separate `Penalty -N` row. Browser tests can check score parity for each version before exposing it. [GameBoards v2 Table Maker](https://gb2.hlorenzi.com/table) · [Table Bot score serialization](https://github.com/BadWolf1023/MKW-Table-Bot/blob/9bcf3d193e646b3f113570fa4423ee46d86f0863/ScoreKeeper.py#L346-L362)

### Known V2 issue with the Starfall tag

Starfall's tag is `ミ★`. Legacy renders both characters. V2 renders the star but draws `ミ` as a box labeled `30DF`. That label is the hexadecimal code point for the katakana letter *mi*, so the character reached the renderer. The default font, Roboto, Rubik Mono One, and a request for Noto Sans JP all reproduced the missing glyph in a hosted V2 test. [Unicode Katakana chart](https://unicode.org/Public/18.0.0/charts/nameslist/30a0/)

Use **Legacy** when exporting the original tag today. These V2 workarounds were tested and deferred.

- A V2-only display alias could map the exact tag `ミ★` to `≡★` for a close visual match or `SF★` for a recognizable abbreviation. Both rendered in a hosted V2 test. The alias would apply only to the export, preserving the stored team tag.
- A native V2 team emblem could display the original mark as artwork. A test sent the original tag with a small PNG using `emblemTag1` and `emblemSrc1`. The image appeared in the tag's place. [Lorenzi V2 API docs](https://gb2.hlorenzi.com/apidocs)

## Match editor integration

```text
Live Match Table     → current compiled match JSON
Match Table Preview  → the database-backed preview snapshot
                     → shared Lorenzi text serializer
                     → Generate PNG
                     → display and Download PNG
```

**Live source.** The editor already passes the compiled match document into the live table. Its race scores, penalties, team color, and explicit missing-player awards are adequate for export. Optional flags live on the source player records and are dropped by the current draft scorecard projection. A draft may have a tag without a full team name. Use the available label and omit unknown flags. [Live table](../../../frontend/src/features/match-editor/EditorMatchTable.tsx#L110) · [Match document fields](../../../frontend/src/features/match-editor/matchJsonEditorModel.ts#L8) · [Compiler](../../../frontend/src/features/match-editor/matchJsonEditorModel.ts#L443) · [Draft scorecard](../../../frontend/src/features/match-editor/draftMatchScorecard.ts#L4)

**Reviewed source.** Export the current database preview snapshot, including its resolved team and player names. It provides scores, race positions, penalties, team color, and missing-player awards. The serializer for match detail does not expose player flags. For initial support, omit them from the reviewed PNG or explicitly carry them alongside the preview's own snapshot. Edits to the current draft must not change the export of a previously reviewed match. [Preview request](../../../frontend/src/features/match-editor/MatchJsonEditor.tsx#L1707) · [Review table section](../../../frontend/src/features/match-editor/MatchJsonEditor.tsx#L3769) · [Match detail serialization](../../../backend/stats_queries.py#L1148)

**Preserve score semantics.** Group counted race scores in blocks of up to four for Per GP, including an in-progress GP. Keep one cell per entered race for Per race, omit unused trailing race slots, and use numeric `0` for absent entries as the parser discards empty pipe segments. Use actual score arrays, with disconnection points already included where recorded. Encode a player penalty once as a negative term alongside the player's gross values. Encode a team penalty as `Penalty -N`. The parser recognizes that reserved name case-insensitively for a nonpositive score. Team missing-player points can be represented by a synthetic positive row to preserve the overall match score. The renderer ranks it as a player row, so the label should make that limitation visible. A fictional check showed a player penalty, a three-point missing-player row, a team penalty, and the intended totals of 31–23. For unaccounted matches or awarded results, offer a format the data supports or omit export until that representation is settled. [Deployed parser and renderer](https://gb.hlorenzi.com/.build/main.js) · [Unaccounted match reference](../../json-editor/unaccounted-matches.md)

**Serialize only display data.** Normalize embedded line breaks and reserved syntax before adding team or player names, preserve Unicode, and percent-encode the text once as the `data` query parameter. Test bracket-like flags in names, reserved `Penalty` names, team headers ending in numbers, and tags containing hyphens. The parser splits a header at its first hyphen and may read a numeric suffix as a player score. Keep friend codes, internal IDs, full match JSON, and any name fallback that exposes a friend code out of the export. Lorenzi may receive the encoded text in its URL logs. Trigger the request from the export action. [Deployed parser](https://gb.hlorenzi.com/.build/main.js)

**Transport and download.** For image display alone, the browser can load the cross-origin PNG as an ordinary image. Because the tested response does not grant cross-origin script access, use a thin same-origin render endpoint for the complete display-and-download feature. Our hosting and local development already route `/api` to the backend. The adapter should build the request to the fixed Lorenzi host, bound the payload, time, and output size, validate the response, and keep raw table text out of application logs. The browser can display the returned PNG as an object URL and download the same bytes with a local filename. Release old URLs when replaced. A draft edit should prevent an older response from appearing as the current live table. **Copy table code** and **Open in Lorenzi** provide a fallback when the image service is unavailable. The export stays independent of Review & Upload. [Firebase rewrites](../../../firebase.json) · [Vite proxy](../../../frontend/vite.config.ts) · [Lorenzi edit URL](https://github.com/BadWolf1023/MKW-Table-Bot/blob/9bcf3d193e646b3f113570fa4423ee46d86f0863/common.py#L289-L290)

A first implementation can put **Lorenzi Table** in both sections and default to **Per GP**, with **Per race** selectable. Choose legacy for the Table Bot appearance and verified graph options. Choose v2 if the community accepts the updated look and wants high-resolution exports, SVG, or league branding inside the table.
