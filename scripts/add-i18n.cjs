/**
 * 补齐本轮新增 UI 文案的桌面版词典（7 语言）。
 * 用法：node scripts/add-i18n.cjs
 * 只补充缺失的键，不覆盖已有翻译。
 */
const fs = require('fs')
const path = require('path')

const file = path.join(__dirname, '..', 'src', 'renderer', 'src', 'locales', 'desktop.json')
const dict = JSON.parse(fs.readFileSync(file, 'utf8'))

/** 键 = 简体中文原文；值 = 各语言译文 */
const ADD = {
  上下文用量: {
    en: 'Context usage',
    'zh-TW': '上下文用量',
    ja: 'コンテキスト使用量',
    de: 'Kontextauslastung',
    es: 'Uso de contexto',
    hi: 'संदर्भ उपयोग'
  },
  物理上限: {
    en: 'Physical limit',
    'zh-TW': '物理上限',
    ja: '物理上限',
    de: 'Physikalisches Limit',
    es: 'Límite físico',
    hi: 'भौतिक सीमा'
  },
  历史: { en: 'History', 'zh-TW': '歷史', ja: '履歴', de: 'Verlauf', es: 'Historial', hi: 'इतिहास' },
  草稿: { en: 'draft', 'zh-TW': '草稿', ja: '下書き', de: 'Entwurf', es: 'borrador', hi: 'ड्राफ़्ट' },
  随应用启动: {
    en: 'Start with the app',
    'zh-TW': '隨應用啟動',
    ja: 'アプリ起動時に開始',
    de: 'Mit der App starten',
    es: 'Iniciar con la app',
    hi: 'ऐप के साथ शुरू करें'
  },
  启动服务: { en: 'Start server', 'zh-TW': '啟動服務', ja: 'サーバーを起動', de: 'Server starten', es: 'Iniciar servidor', hi: 'सर्वर शुरू करें' },
  停止服务: { en: 'Stop server', 'zh-TW': '停止服務', ja: 'サーバーを停止', de: 'Server stoppen', es: 'Detener servidor', hi: 'सर्वर रोकें' },
  处理中: { en: 'Working…', 'zh-TW': '處理中…', ja: '処理中…', de: 'Wird ausgeführt…', es: 'Procesando…', hi: 'प्रक्रिया जारी…' },
  启动失败: { en: 'Failed to start', 'zh-TW': '啟動失敗', ja: '起動に失敗', de: 'Start fehlgeschlagen', es: 'Error al iniciar', hi: 'शुरू नहीं हो सका' },
  停止失败: { en: 'Failed to stop', 'zh-TW': '停止失敗', ja: '停止に失敗', de: 'Stoppen fehlgeschlagen', es: 'Error al detener', hi: 'रोका नहीं जा सका' },
  '服务运行中；修改端口或密钥需重启服务生效。': {
    en: 'Server is running; restart it for port or key changes to take effect.',
    'zh-TW': '服務運行中；修改連接埠或金鑰需重啟服務生效。',
    ja: 'サーバー稼働中。ポートやキーの変更は再起動後に反映されます。',
    de: 'Server läuft; Port- oder Schlüsseländerungen gelten nach einem Neustart.',
    es: 'El servidor está activo; los cambios de puerto o clave requieren reiniciar.',
    hi: 'सर्वर चल रहा है; पोर्ट या कुंजी बदलाव के लिए पुनः आरंभ करें।'
  },
  '点击启动即在当前会话立即生效，无需保存设置。': {
    en: 'Start applies immediately to this session — no need to save settings.',
    'zh-TW': '點擊啟動即在目前工作階段立即生效，無需儲存設定。',
    ja: '「起動」を押すとこのセッションに即時反映されます（設定の保存は不要）。',
    de: '„Starten“ wirkt sofort in dieser Sitzung — kein Speichern nötig.',
    es: 'Iniciar se aplica al instante en esta sesión, sin guardar ajustes.',
    hi: 'शुरू करें तुरंत इस सत्र पर लागू होता है — सेटिंग सहेजने की आवश्यकता नहीं।'
  },
  引擎安装: {
    en: 'Engine install',
    'zh-TW': '引擎安裝',
    ja: 'エンジンのインストール',
    de: 'Engine-Installation',
    es: 'Instalación del motor',
    hi: 'इंजन इंस्टॉल'
  },
  续传: { en: 'resumed', 'zh-TW': '續傳', ja: '再開', de: 'fortgesetzt', es: 'reanudado', hi: 'फिर से शुरू' },
  取消安装: {
    en: 'Cancel install',
    'zh-TW': '取消安裝',
    ja: 'インストールを中止',
    de: 'Installation abbrechen',
    es: 'Cancelar instalación',
    hi: 'इंस्टॉल रद्द करें'
  },
  暂停: {
    en: 'Pause',
    'zh-TW': '暫停',
    ja: '一時停止',
    de: 'Pause',
    es: 'Pausar',
    hi: 'रोकें'
  },
  继续: {
    en: 'Resume',
    'zh-TW': '繼續',
    ja: '再開',
    de: 'Fortsetzen',
    es: 'Continuar',
    hi: 'जारी रखें'
  },
  已暂停: {
    en: 'Paused',
    'zh-TW': '已暫停',
    ja: '一時停止中',
    de: 'Pausiert',
    es: 'Pausado',
    hi: 'रुका हुआ'
  },
  按住可拖动: {
    en: 'Hold and drag to move',
    'zh-TW': '按住可拖曳',
    ja: '長押しで移動',
    de: 'Zum Verschieben ziehen',
    es: 'Mantén pulsado y arrastra para mover',
    hi: 'खींचकर स्थानांतरित करें'
  }
}

let added = 0
for (const [lang, obj] of Object.entries(dict)) {
  if (lang === '_comment' || lang === 'zh-CN') continue
  for (const [key, values] of Object.entries(ADD)) {
    if (obj[key] !== undefined) continue
    const translated = values[lang]
    if (!translated) continue
    obj[key] = translated
    added++
  }
}

fs.writeFileSync(file, `${JSON.stringify(dict, null, 1)}\n`, 'utf8')
console.log(`[i18n] added ${added} entries to ${file}`)
