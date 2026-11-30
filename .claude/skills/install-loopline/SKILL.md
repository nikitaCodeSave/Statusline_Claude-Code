---
name: install-loopline
description: Установить loopline пользователю из маркетплейса. Использовать, когда просят установить loopline или подключить его.
---

# Установка loopline пользователю

1. Обновите Claude Code до последнего релиза: `claude update`. Старые релизы мод не поддерживает.
2. Выполните `claude plugin marketplace add nikitaCodeSave/Statusline_Claude-Code`, затем `claude plugin install loopline@nikitacodesave`.

Готово, когда `claude plugin list` показывает `loopline@nikitacodesave` включённым. Скажите пользователю выполнить `/reload-plugins` в уже открытых сессиях.
