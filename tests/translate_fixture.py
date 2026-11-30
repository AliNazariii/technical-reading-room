#!/usr/bin/env python3
"""Match the fixture's hand-written Persian translation to the extracted units."""

from argparse import ArgumentParser
import json
from pathlib import Path


TRANSLATIONS = {
    "A Short Guide to Durable Logs": "راهنمای کوتاه لاگ‌های ماندگار",
    "Preface": "پیشگفتار",
    "A log is a sequence of records. Each record describes a change that can be replayed.": "لاگ دنباله‌ای از رکوردهاست. هر رکورد تغییری را توصیف می‌کند که می‌توان دوباره اعمالش کرد.",
    "Read about [[O1]]durability boundaries[[C1]] before writing a recovery program.": "پیش از نوشتن برنامهٔ بازیابی، دربارهٔ [[O1]]مرزهای ماندگاری[[C1]] بخوانید.",
    "The commit log": "لاگ ثبت تغییرات",
    "Appending and syncing are distinct operations. A crash may happen between them.": "افزودن و همگام‌سازی دو عملیات جداگانه‌اند. ممکن است بین آن‌ها فرایند از کار بیفتد.",
    "A [[O1]]durability boundary[[C1]] follows a successful [[X3]] call.[[X4]]": "پس از فراخوانی موفق [[X3]] از [[O1]]مرز ماندگاری[[C1]] عبور می‌کنیم.[[X4]]",
    "Two boxes connected by an arrow showing the transition from a pending record to a durable record.": "پیکانی میان دو جعبه گذار از رکورد در انتظار به رکورد ماندگار را نشان می‌دهد.",
    "Figure [[X1]]. A synced record can be replayed after restarting.": "شکل [[X1]]. پس از راه‌اندازی دوباره، می‌توان رکورد همگام‌شده را بازپخش کرد.",
    "This example appends a record and then syncs the file.": "این مثال یک رکورد می‌افزاید و سپس فایل را همگام می‌کند.",
    "Log states": "وضعیت‌های لاگ",
    "Operation": "عملیات",
    "Caller observation": "مشاهدهٔ فراخواننده",
    "After a successful sync": "پس از همگام‌سازی موفق",
    "After a process restart": "پس از راه‌اندازی دوبارهٔ فرایند",
    "After a storage restart": "پس از راه‌اندازی دوبارهٔ ذخیره‌ساز",
    "Recommended action": "اقدام پیشنهادی",
    "Append": "افزودن",
    "Visible to the current writer": "قابل مشاهده برای نویسندهٔ فعلی",
    "Durable": "ماندگار",
    "Replayable": "قابل بازپخش",
    "Advance the checkpoint": "نقطهٔ بازیابی را جلو ببرید",
    "Sync requests depend on the guarantees offered by the storage device. [[O1]]Back to the paragraph[[C1]]": "درخواست‌های همگام‌سازی به تضمین‌های دستگاه ذخیره‌سازی وابسته‌اند. [[O1]]بازگشت به بند[[C1]]",
    "[[O1]]Continue with recovery[[C1]]": "[[O1]]ادامه در بخش بازیابی[[C1]]",
    "Recovery": "بازیابی",
    "Find the latest checkpoint and replay the subsequent complete records in order.": "آخرین نقطهٔ بازیابی را پیدا کنید و رکوردهای کامل پس از آن را به ترتیب بازپخش کنید.",
    "Stop at an incomplete record. Its checksum helps detect the interrupted write.": "با رسیدن به رکورد ناتمام توقف کنید. جمع مقابله‌ای آن به تشخیص نوشتن نیمه‌کاره کمک می‌کند.",
    "Return to [[O1]]the commit diagram[[C1]] to review the write path.": "برای مرور مسیر نوشتن، به [[O1]]نمودار ثبت تغییرات[[C1]] برگردید.",
    "Index": "نمایه",
    "[[O1]]Durability boundary[[C1]]": "[[O1]]مرز ماندگاری[[C1]]",
    "[[O1]]Replay[[C1]]": "[[O1]]بازپخش[[C1]]",
    "Durability boundaries": "مرزهای ماندگاری",
    "Figure [[X1]]": "شکل [[X1]]",
}


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--units", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    arguments = parser.parse_args()
    units = json.loads(arguments.units.read_text(encoding="utf-8"))
    missing = sorted({unit["source"] for unit in units} - TRANSLATIONS.keys())
    if missing:
        parser.error(f"No hand-written translation for {missing!r}")
    translations = {unit["id"]: TRANSLATIONS[unit["source"]] for unit in units}
    arguments.out.write_text(json.dumps(translations, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
