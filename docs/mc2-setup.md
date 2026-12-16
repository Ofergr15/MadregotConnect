# מחשב 2 — הקמה חד-פעמית של "אוטובוס המשימות"

**מה זה:** פטריק (במק) פותח משימה כ-Issue בריפו הפרטי `Ofergr15/MadregotConnect-native` עם התווית `mc2:todo`.
הסוכן במחשב 2 בודק כל דקה, לוקח משימה אחת, מריץ Claude Code על ענף חדש, מריץ typecheck/test/lint,
דוחף את הענף, ומדווח חזרה על ה-Issue. פטריק אוסף את התוצאה לתור ול-sweep.log, ובאפליקציית פטריק
מופיע "מחשב 2" (מחובר / דופק אחרון / משימה נוכחית). **אין יותר העתק-הדבק.**

הסוכן **אף פעם** לא ממזג PR, לא דוחף ל-main, לא עושה force-push, לא נוגע ב-.github/workflows ולא מריץ Xcode.

## מה צריך לפני (פעם אחת)
- Node 22, `gh` מחובר לחשבון עם גישה לריפו הפרטי (`gh auth status`), ו-`claude` מחובר.
- מקום פנוי: ~3 GB (שכפול חלקי + node_modules).

## להדביק בטרמינל של מחשב 2 (פעם אחת)
```bash
# 1. בדיקות
node -v && gh auth status && claude --version
# 2. ריפו עבודה (שכפול חלקי, חוסך מקום)
git clone --filter=blob:none https://github.com/Ofergr15/MadregotConnect-native.git ~/code/mc2-work
# 3. הסקריפטים של הסוכן — בתיקייה נפרדת, כדי שהחלפת ענפים לא תמחק אותם
mkdir -p ~/mc2-agent && cd ~/code/mc2-work && git fetch -q https://github.com/Ofergr15/MadregotConnect.git main \
  && git show FETCH_HEAD:scripts/mc2-agent.mjs > ~/mc2-agent/mc2-agent.mjs \
  && git show FETCH_HEAD:scripts/patrick-bus.mjs > ~/mc2-agent/patrick-bus.mjs
# 4. התקנה לבדיקות
cd ~/code/mc2-work && git switch -q native-ios && npm ci --no-audit --no-fund
# 5. הפעלה ברקע
MC2_DIR=~/code/mc2-work MC2_ID=mc2 nohup node ~/mc2-agent/mc2-agent.mjs run > ~/mc2-agent/agent.log 2>&1 & echo $! > ~/mc2-agent/pid
# 6. בדיקה שהוא חי (אמור להראות "mc2 agent ..." ואז שקט)
sleep 5; tail -3 ~/mc2-agent/agent.log
```

## איך לעצור / להפעיל מחדש
```bash
kill $(cat ~/mc2-agent/pid)          # עוצר (מסיים קודם את הצעד הנוכחי)
tail -f ~/mc2-agent/agent.log        # לראות מה הוא עושה
```
להפעלה מחדש (למשל אחרי הפעלת המחשב): שורה 5 שוב.

## הערות
- עד שה-PR של האוטובוס ימוזג ל-main, בשורה 3 להחליף `main` ב-`patrick-task-bus`.
- אם הוא כותב "checkout is dirty" — מישהו ערך ידנית ב-`~/code/mc2-work`. לנקות שם ולחכות לדקה הבאה.
- ענפי משימה מ-`native-ios` נדחפים לריפו הפרטי. משימה שסומנה `--push origin` (שרת/אתר בלבד) נדחפת ל-origin, ונכשלת אם נגעה ב-`ios/`.

## צד פטריק (במק)
```bash
node scripts/patrick-bus.mjs send --title "…" --branch mc2/xyz --queue Q-123 --brief-file brief.md   # שולח
node scripts/patrick-bus.mjs status     # דופק + משימות פתוחות
node scripts/patrick-bus.mjs collect    # רץ אוטומטית בכל סיבוב של patrick-worker
```
