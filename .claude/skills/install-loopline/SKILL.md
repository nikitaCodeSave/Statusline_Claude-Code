---
name: install-loopline
description: Установить loopline пользователю из маркетплейса. Использовать, когда просят установить loopline или подключить его.
---

# Установка loopline пользователю

1. Обновите Claude Code до последнего релиза: `claude update`. Старые релизы мод не поддерживает.
2. Выполните `claude plugin install loopline --marketplace nikitaCodeSave/Statusline_Claude-Code`: команда сама добавит маркетплейс.

Готово, когда `claude plugin list` показывает `loopline@nikitacodesave` включённым. Скажите пользователю выполнить `/reload-plugins` в уже открытых сессиях.
