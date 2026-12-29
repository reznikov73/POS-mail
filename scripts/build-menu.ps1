# ════════════════════════════════════════════════════════════════════
# POS Mail — пульт сборки. Запуск: build-menu.bat (двойной клик) в корне.
# Журнал сборки: docs\build-log.txt. Подробности: docs\AGENT-ONBOARDING.md.
# ════════════════════════════════════════════════════════════════════

$ErrorActionPreference = "Continue"
$root   = Split-Path -Parent $PSScriptRoot
Set-Location $root
# Пульт работает из чистой консоли, где cargo может быть не в PATH (он в $env:USERPROFILE\.cargo\bin).
# Пункты 3/5/6 зовут cargo напрямую и без этого упадут «not found», хотя cargo стоит (§3 AGENT-ONBOARDING).
$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:PATH"
$log    = Join-Path $root "docs\build-log.txt"

function Get-Version {
    try {
        $c = Get-Content (Join-Path $root "src-tauri\tauri.conf.json") -Raw | ConvertFrom-Json
        return [string]$c.version
    } catch { return "?" }
}

function Ok   { param($m) Write-Host $m -ForegroundColor Green }
function Warn { param($m) Write-Host $m -ForegroundColor Yellow }
function Fail { param($m) Write-Host $m -ForegroundColor Red }
function Info { param($m) Write-Host $m -ForegroundColor Cyan }
function Hint { param($m) Write-Host $m -ForegroundColor DarkGray }

function Wait-Enter {
    Write-Host ""
    Read-Host "Нажмите Enter, чтобы вернуться в меню" | Out-Null
}

function Show-LogTail {
    param([int]$Count = 12)
    if (Test-Path $log) {
        Warn ("Журнал: {0} — последние строки:" -f $log)
        Get-Content $log -Tail $Count | ForEach-Object { Hint ("   " + $_) }
    }
}

function Show-Artifacts {
    $exe = Get-Item (Join-Path $root "src-tauri\target\release\POSmail.exe") -ErrorAction SilentlyContinue
    $nsisDir = Join-Path $root "src-tauri\target\release\bundle\nsis"
    $setup = $null
    $v = Get-Version
    if (Test-Path $nsisDir) {
        $setup = Get-ChildItem $nsisDir -Filter ("POS Mail_{0}_x64-setup.exe" -f $v) -ErrorAction SilentlyContinue |
                 Select-Object -First 1
        if (-not $setup) {
            $setup = Get-ChildItem $nsisDir -Filter "*-setup.exe" -ErrorAction SilentlyContinue |
                     Sort-Object LastWriteTime -Descending | Select-Object -First 1
        }
    }
    if ($exe -and $setup) {
        Ok "Готово! Оба файла на месте:"
        Ok ("   программа : {0}  ({1:N1} МБ)" -f $exe.FullName, ($exe.Length / 1MB))
        Ok ("   установщик: {0}  ({1:N1} МБ)" -f $setup.FullName, ($setup.Length / 1MB))
        Hint "   (пункт 8 открывает папку с этими файлами)"
    } else {
        Fail "Сборка сообщила об успехе, но файлов не нашлось — смотрите журнал."
    }
}

# Запуск шага: вывод команды идёт и на экран, и в журнал.
function Run-Step {
    param([string]$Heading, [scriptblock]$Step)
    Write-Host ""
    Info $Heading
    Hint ("Начато: {0:HH:mm:ss}. Не закрывайте окно — дождитесь результата." -f (Get-Date))
    if (Test-Path $log) { Clear-Content $log -ErrorAction SilentlyContinue }
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    & $Step 2>&1 | ForEach-Object {
        $line = $_.ToString()
        Hint $line
        try { Add-Content -Path $log -Value $line -Encoding UTF8 } catch { }
    }
    $sw.Stop()
    Hint ("Заняло: {0:N0} с" -f $sw.Elapsed.TotalSeconds)
    return @($LASTEXITCODE, [math]::Round($sw.Elapsed.TotalSeconds))
}

# ─── Основной цикл меню ─────────────────────────────────────────────
while ($true) {
    $ver = Get-Version
    try { Clear-Host } catch { }
    $gitCount = 0
    try { $gitCount = @(git status --porcelain 2>$null).Count } catch { }
    $gitNote = if ($gitCount -gt 0) { "несохранённых изменений: $gitCount" } else { "изменения сохранены" }

    Info ("════ POS Mail — пульт сборки (версия {0}) ════" -f $ver)
    Hint ("Git: " + $gitNote)
    Write-Host ""
    Write-Host "  1. Быстрая проверка после правок (~10 секунд)"
    Hint  "     Автотесты и пробная сборка окна; установщик не создаётся."
    Hint  "     Нажимайте после каждой правки кода: зелёное ОК — ничего не сломано."
    Write-Host "  2. Полная сборка: программа + установщик (5–7 минут)"
    Hint  "     Два готовых файла: POSmail.exe и установщик POS Mail_<версия>_x64-setup.exe."
    Hint  "     В конце скрипт сам проверит оба файла и покажет их размер."
    Write-Host "  3. Собрать только программу, без установщика (~5 минут)"
    Hint  "     То же, что пункт 2, но быстрее — если нужен только exe, чтобы запустить."
    Write-Host "  4. Запустить программу «на живую» (режим правки)"
    Hint  "     Окно программы само обновляется при сохранении кода. Закроете окно — вернётесь сюда."
    Write-Host "  5. Проверить внутреннюю (невидимую) часть программы"
    Hint  "     Прогоняет её автотесты — проверку логики без графики. Сейчас тестов нет."
    Write-Host "  6. Контроль качества кода (строгий)"
    Hint  "     Указывает неаккуратные места во внутреннем коде. Сейчас 2 известных замечания."
    Write-Host "  7. Разнести номер версии по всем файлам проекта"
    Hint  "     Меняете версию в одном файле настроек — скрипт проставит её в остальных."
    Write-Host "  8. Открыть папку с готовыми файлами"
    Hint  "     Проводник с POSmail.exe и подпапкой bundle\nsis, где лежит установщик."
    Write-Host "  0. Выход"
    Write-Host ""
    $choice = Read-Host "Выбор"

    switch ($choice) {
        "1" {
            $rc, $sec = Run-Step "Пункт 1 — быстрая проверка: автотесты, затем пробная сборка окна." {
                npm test
                if ($LASTEXITCODE -eq 0) { npm run build }
            }
            if ($rc -eq 0) { Ok ("Готово — всё в порядке ({0} с). Код можно собирать." -f $sec) }
            else { Fail "Что-то не получилось. Последние строки журнала:"; Show-LogTail }
            Wait-Enter
        }
        "2" {
            $rc, $sec = Run-Step "Пункт 2 — полная сборка: программа и установщик. Обычно 5–7 минут." {
                npm run tauri build
            }
            if ($rc -eq 0) { Show-Artifacts }
            else { Fail "Сборка не удалась. Последние строки журнала:"; Show-LogTail }
            Wait-Enter
        }
        "3" {
            $rc, $sec = Run-Step "Пункт 3 — сборка только программы: сначала обновляется страница, затем exe." {
                npm run build
                if ($LASTEXITCODE -eq 0) { cargo build --release --manifest-path src-tauri/Cargo.toml }
            }
            if ($rc -eq 0) { Ok ("Готово ({0} с). Программа: src-tauri\target\release\POSmail.exe" -f $sec) }
            else { Fail "Сборка не удалась. Последние строки журнала:"; Show-LogTail }
            Wait-Enter
        }
        "4" {
            Write-Host ""
            Info "Пункт 4 — запуск программы в режиме правки."
            Hint  "Откроется окно программы. Закройте его, чтобы вернуться в меню."
            npm run tauri dev
            Ok "Окно закрыто — вернулись в меню."
            Wait-Enter
        }
        "5" {
            $rc, $sec = Run-Step "Пункт 5 — автотесты внутренней части программы." {
                cargo test --manifest-path src-tauri/Cargo.toml
            }
            if ($rc -eq 0) { Ok "Готово — внутренние тесты в порядке." }
            else { Fail "Тесты не прошли. Последние строки журнала:"; Show-LogTail }
            Wait-Enter
        }
        "6" {
            $rc, $sec = Run-Step "Пункт 6 — строгий контроль качества кода." {
                cargo clippy --manifest-path src-tauri/Cargo.toml -- -D warnings
            }
            if ($rc -eq 0) { Ok "Готово — замечаний нет." }
            else {
                Fail "Найдены замечания."
                Warn "Сейчас в проекте есть 2 известных замечания (подробности: docs\AGENT-ONBOARDING.md):"
                Warn "   src\ai\gigachat.rs:480   и   src\mail\store.rs:1790"
                Warn "Если выше показаны другие файлы — появилось новое, стоит разобраться."
            }
            Wait-Enter
        }
        "7" {
            Write-Host ""
            Info "Пункт 7 — разнести версию из src-tauri\tauri.conf.json в Cargo.toml и package.json."
            & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root "scripts\sync-version.ps1")
            if ($LASTEXITCODE -eq 0) { Ok ("Готово. Актуальная версия: {0}" -f (Get-Version)) }
            else { Fail "Скрипт синхронизации завершился с ошибкой." }
            Wait-Enter
        }
        "8" {
            $dir = Join-Path $root "src-tauri\target\release"
            if (Test-Path $dir) {
                Start-Process explorer.exe $dir
                Ok "Открыл папку. Установщик лежит в подпапке bundle\nsis."
            } else {
                Warn "Папки с готовыми файлами ещё нет — сначала выполните сборку (пункт 2)."
            }
            Wait-Enter
        }
        "0" {
            Info "До связи!"
            exit 0
        }
        default {
            Warn "Нет такого пункта — введите число от 0 до 8."
            Wait-Enter
        }
    }
}
