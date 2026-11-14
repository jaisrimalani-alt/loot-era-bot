# Loot-era 24x7 Automated Indian Deals Bot (`@loot_era_deals`)

Automated Indian deals & affiliate engine for **Amazon.in** (`looteradea0b5-21`) and **Cuelinks** (`cid=335927`).

## How to Run 24/7 for ₹0 on GitHub Actions (Even When Your Mac Is Off)

1. **Create a Private GitHub Repository**
   * Go to [github.com/new](https://github.com/new), name it `loot-era-bot`, set it to **Private**, and click **Create repository** (leave "Add a README" unchecked).

2. **Add Your 2 Secrets in GitHub**
   * In your new GitHub repo, open **Settings → Secrets and variables → Actions → New repository secret** and add:
     * `TELEGRAM_BOT_TOKEN` → copy value from your local `.env`
     * `CUELINKS_API_KEY` → copy value from your local `.env`

3. **Push This Folder from Terminal**
   ```bash
   cd "/Users/jaisrimalani/Documents/Antigravity - IGNOU/loot-era-bot"
   git remote add origin https://github.com/<YOUR_GITHUB_USERNAME>/loot-era-bot.git
   git push -u origin main
   ```
   *(After pushing, open the **Actions** tab in GitHub and click **Run workflow** once to verify it live. From then on, it runs automatically every 15 minutes 24/7!)*

## Run Locally
```bash
npm start   # Post 1 cycle now
npm run daemon  # Keep posting every 15 minutes
```
