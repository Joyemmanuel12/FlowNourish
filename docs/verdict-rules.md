# How FlowNourish rates food

FlowNourish gives every food one of three verdicts from the product requirements:

| Verdict | Meaning |
|---|---|
| **Great choice** | Anti-inflammatory, hydrating, or rich in magnesium, iron, potassium or omega-3s. |
| **Eat in moderation** | Neutral, or a mild trigger depending on portion and today's symptoms. |
| **Best to avoid today** | High in caffeine, refined sugar, salt, alcohol or heavy saturated fat. |

## 1. Tags and weights

Each food in `data.js` has nutrition tags. Each tag adds or subtracts points:

| Helps | Points | Hurts | Points |
|---|---|---|---|
| omega3 | +1.5 | alcohol | −3 |
| mag, iron, potassium, antiinf, hydrating, lean, debloat | +1 | caffeine, sugar, sodium | −2 |
| warm, calcium, b6, protein, probiotic, fiber | +0.5 | satfat, fried, redmeat | −1.5 |
| | | lowcaffeine, spicy, carbonated, processed, refined | −1 |
| | | natsugar | −0.5 |

A total of **2 or more** is Great choice. A total of **−1.5 or less** is Best to avoid today. Anything in between is Eat in moderation. A few foods, such as water, have a fixed verdict.

## 2. Today's symptoms

If you've logged symptoms today, the verdict adjusts:

- **Nausea or diarrhoea (2/5 or more):** fried, spicy, fatty, dairy, alcoholic, caffeinated and fizzy foods lose 3 points.
- **Bloating (3/5 or more):** salty, fizzy and dairy foods lose 1 point.
- **Cramps (3/5 or more):** caffeine, red meat, alcohol and sugar lose 1 point.
- **Constipation (2/5 or more):** fibre gains half a point.

## 3. Your own history

After each period, the Cycle Wrap-Up compares days you ate a food with days you didn't. If cramps, bloating or another symptom differs by at least 1 point (1.5 points if you only ate it once), the food joins your safe or trigger list. You can also mark foods yourself.

- A **trigger** is always Best to avoid today.
- A **safe** food moves up one level, except alcohol.

## 4. Reading a search

- "spicy red meat dish and a caffeinated soda" is split into Steak and Soda, and each gets its own verdict. The meal gets the worse of the two.
- Describing words attach to the food they describe: "fried", "spicy" and "salty" add a trigger, while "decaf", "unsweetened", "baked" and "mild" remove one.
- Small typos are corrected ("bananna" is read as Banana).

These rules are general guidance from period nutrition research. They are not medical advice and have not been clinically reviewed.