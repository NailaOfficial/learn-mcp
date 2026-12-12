# CLIENT.md

Is file mein sirf wohi likha hai jo asal mein hua. Salman ki apni raay (section 4 aur 5) abhi baaqi hai. Monthly price Rs 3,000 par Naila ki batayi hui manzoori aa chuki hai (section 3); setup fee aur service shuru hone ki tareekh pending hain.

**Source labels (kis baat ka zariya kya hai):**
- [Sawalnama] Salman ke apne online jawab (poll ke PDF se milaye gaye).
- [WhatsApp 11 Dec] Salman ke WhatsApp par likhe 3 jawab, Naila ke paas chat mein hain.
- [Call 12 Dec] 28 minute ki call; jo Naila ne bataya.
- [Draft, tasdeeq baaqi] AI ya kisi aur ka likha hua khulasa; jab tak Salman khud confirm na kare, ye "Salman ke lafz" nahi hai.

## Client (final, 12 December 2026)
Naam: Salman Rashid
Business: building material ki dukaan (cement, sariya, eent, rait, bajri, pipes aur fittings)
Kitne log, kitni cheezein: 2 se 3 log stock dekhte hain; 200 se 1000 cheezein
Tareekh: 11 December 2026
Kaise baat hui: online sawalnama (naam ke saath jawab) aur phir WhatsApp par 3 sawal (11 December, likhe hue jawab). Phir 12 December ko WhatsApp call (28 minute) par screen share ke saath demo.

## 1. Discovery notes (interview)
[Sawalnama, PDF se milaya gaya: kya bechte hain, kitni cheezein, hisab, kami ka pata, dono masle, pichli baar ka waqia ("Cement kam par gaya aur customer ka poora order nahi de sake, jabke kuch fittings kaafi arse se pari hain."), salesman, 2 se 3 log, staff ko kuch hi, roz "Kya khatam ho raha hai", kharcha, unit aur toota hua maal.]
[WhatsApp 11 Dec: maal kitne din mein aata hai, sab se zyada kya bikta hai, kya para rehta hai, aur neeche ke 4 lafz.]

- Abhi stock kaise track karte hain: register ya copy, aur WhatsApp.
- Kab pata chalta hai ke cheez khatam ho rahi hai: staff bata deta hai.
- Order kaun deta hai: staff kami batata hai, lekin salesman ko final order Salman khud deta hai. Salesman dukaan par aata hai.
- Maal kitne din mein aata hai: aam taur par order ke 2 se 3 din mein; supplier ke paas kami ho to der lagti hai.
- Sab se zyada kya bikta hai: cement aur sariya.
- Kya arse se para rehta hai: pipes ki kuch fittings aur kam chalne wale sizes.
- Sab se bara masla: stock dono taraf ka masla hai. Pichli baar cement kam par gaya aur grahak ka poora order nahi de sake, jabke kuch fittings kaafi arse se pari hain.
- Kya chahta hai: roz sab se pehle "kya khatam ho raha hai" jaanna.
- Alag hisab: cement bags, sariya ka weight, pipes ki length. Toota ya kharab maal bhi record ho.
- Mahine ka kharcha: Rs 1,000 se 3,000 tak. Form mein ghalti se "Rs 3,000 se zyada" chun liya tha; Salman ne baad mein khud sahi kiya (11 December 2026).
- Un ke apne lafzon mein [WhatsApp 11 Dec; Naila apni chat se lafz-ba-lafz milaye, maine ab tak sirf ye mana hai, PDF mein ye nahi hain]:
  - "Cement kabhi kam par jata hai aur customer ka poora order nahi de pate."
  - "Staff mujhe kami bata deta hai, lekin salesman ko final order main khud deta hoon."
  - "Purchase rate, supplier ki payment aur munafa sirf mujhe nazar aaye."
  - "Stock ki entry staff kar sake, lekin rate badalne ya entry delete karne ki ijazat mere paas ho."

## 1b. Doosri dukaan, Al Jammaz Technologies (12 December 2026)
Ye doosri dukaan ka jawab 12 December ko aaya (online sawalnama, phir 3 sawalon ke likhe hue jawab). Live call nahi hui.

- Kya bechte hain: IT ka samaan, jaise laptop, desktop, SSD, RAM, network cables.
- Kitni cheezein: 1000 se zyada.
- Abhi hisab: koi software pehle se istemal hota hai.
- Kam hone ka pata: khud shelf dekh kar.
- Khatam ya zyada: dono.
- Maal kaise mangwate hain: salesman aata hai.
- Kitne log stock dekhte hain: sirf malik. Sab ko sab kuch nahi dikhna chahiye, staff ko kuch hi.
- Roz kya jaanna chahte hain: kya khatam ho raha hai, aur kab kitna order dun.
- Mahine ka kharcha: Rs 3,000 se zyada.
- Un ke apne lafzon mein (3 sawalon ke jawab):
  - Tezi se bikne wali cheezein: "SSD, Ram, Laptop, Desktop, Monitor, printer toner". Kam bikne wali: "Cables, fiber patch codes, cabinets etc".
  - Maal kab aata hai: "depend if stock available with supplier then immediate deliver, otherwise delivery ETA always different depending nature of item".
  - Staff ko kya dikhe: "Staff ko Sirf available stock quality and sale price" (unho ne quality likha, main ise quantity samajhta hoon). Malik ko: "sab kuch kia purchase ho raha hai kitna main ho raha aur kia sale ho raha hai aur kitna main sale hoo raha hai, kia profit ratio hai etc".

**Is dukaan ki baaton ka mere banaye hue system se milan (honestly):**
| Un ki baat | Mere system mein |
| --- | --- |
| Staff ko sirf quantity dikhe, malik ko purchase | Hai. Purchase rate aur total sirf admin ko milte hain (money.ts). |
| Kab kitna order dun | Hai. suggest_reorder aur weekly review. |
| Staff ko sale price dikhe | **Nahi hai.** Product mein sirf purchase cost (unit_cost) hai, sale price ka column hi nahi. |
| Profit ratio, kitna bika (raqam mein) | **Nahi hai.** Bike hue units milte hain, bechi hui raqam ya profit nahi. |
| Har cheez ka alag ETA | **Poora nahi.** Lead time supplier ke hisab se hai, har item ka alag nahi. |
| 1000 se zyada cheezein | Dikhane aur dhoondhne ke liye theek, lekin itni cheezein hath se daalna mushkil: product import ka tool maine nahi banaya. |
| Pehle se software hai | Naya software badalne ki wajah chahiye; ye dukaan abhi mere system ke liye kamzor fit hai. |

## 1d. Al Jammaz Technologies, 12 December 2026 (WhatsApp call, screen share, phir likhe jawab)
Naila ne WhatsApp call par screen share kar ke demo dikhaya (reorder suggestions, draft orders, damaged stock, tezi se kam hone wali cheezein). Phir un ke 6 jawab likh kar aaye:
1. Abhi kaun sa software, badalna? Jawab: "Tranquil, change abhi kuch nhi" (software ka naam jaisa unho ne likha; abhi badalne ka irada nahi).
2. Sale price: "her cheez ki alag alag sale price hai".
3. Profit: "Sale-purchase, profit Sirf authorized person ko hi dekhna chahi, like owner ya finance etc".
4. 1000+ cheezein kahan: "Software main enter hain".
5. Delivery: "Delivery time item by item mukhtalif hota hai, depend on availability".
6. Demo aur price: "Haan try kia ja sakta hai, aur monthly 3000 ok hain".

Is se saaf hua: har cheez ka apna sale price chahiye, profit sirf malik ya finance ko dikhe, ETA har item ka alag, aur Rs 3,000 mahina theek hai. Ye sab abhi nahi bana (sale price, profit, per-item ETA, import).

## 1c. Faisla: Salman Rashid final
12 December 2026 ko dono dukanon ke jawab dekh kar maine Salman Rashid ko final client rakha. Wajah:
- Salman ki zarooratein mere system se milti hain: staff ko paisa na dikhe aur toota hua maal alag record ho (ye dono maine uske jawab ke baad banaye aur test kiye), har cheez ki apni unit hai, aur "kya khatam ho raha hai" uska pehla sawal hai.
- Uske paas pehle se software nahi, register aur WhatsApp hai, to badalne ki wajah saaf hai. Budget Rs 1,000 se 3,000 mahina hai aur mere tentative price se milta hai.
- Al Jammaz Technologies ko jo chahiye (sale price, profit ratio, har item ka ETA, bohat sari cheezon ka import) wo abhi nahi bana. Wo agla qadam hai, is baar nahi kiya.
- Al Jammaz ka budget (Rs 3,000 se zyada) aur "profit ratio" ki zaroorat batati hai ke bade IT dukaan ke liye alag, mehngi shakal ho sakti hai. Isko maine aglay version ki ghair-aazmayi zaroorat ke taur par likha hai, kisi ne ise mere system par aazmaya nahi.

## 2. Proposal (ek page)
**Scope (kya milega):**
- Stock dekhna: har cheez ki quantity, kya kam hai, kya order par hai (Claude ya ChatGPT mein poochh kar).
- Haftay ka reorder: kam hone wali cheezon ki list supplier ke hisab se, aur usse purchase order ka draft.
- Staff stock ki entry kar sake: aaya hua maal, bika hua maal, wapas aaya hua maal, aur correction.
- Salman (malik) final purchase order submit kare. Staff koi bhi order submit nahi kar sakta, raqam chhoti ho ya badi: sirf malik submit karta hai (pehle hadd wala rule tha, ab nahi hai; CHANGELOG 1.2.0 dekhein).
- Har cheez ki apni unit (bag, kg, foot) taake cement, sariya aur pipes ka hisab alag rahe.
- Staff ko sirf stock dikhe; malik ko baqi sab.

**Salman ki do baaton ke liye code mein do badlav kiye gaye (11 December 2026, tests ke saath; deploy ho chuka hai aur Claude mein live test ho chuka hai, dekhein VERIFICATION.md):**
1. Purchase rate, stock ki value, line ki raqam aur order ka total ab sirf malik (admin) ko milta hai. Staff ko ye server se hi nahi bheja jata (sirf screen par chhupana nahi).
2. Toota ya kharab maal ab alag wajah "damaged" se record hota hai: stock kam hota hai, kis ne kiya aur kyun ye likha rehta hai, aur audit record bhi banta hai.

Baqi hadd: company settings (approval limit) har member parh sakta hai; ye Salman ne nahi manga tha.

**Out of scope (kya nahi milega):**
- Hisab kitab, supplier ki payment, munafa ka hisab aur tax.
- Product ki entry (naya product banana ya rate badalna) Claude se nahi, shuru mein ek baar hum load kar denge.
- Aadha maal receive karna (order poora hi receive hota hai).
- Bill ya invoice chhapna.

**Kaun use karega, kis role mein:**
- Salman Rashid: admin (malik). Rate, order submit, cancel, sab.
- Staff (2 se 3 log): member. Stock dekhna aur entry karna.

## 3. Price
Salman ka budget: Rs 1,000 se 3,000 mahina.

**Monthly price: Rs 3,000** (12 Dec 2026, 4:30 PM ke baad). Source: Naila ne bataya ke Salman Rs 3,000 mahina dene par razi hain (Naila ki taraf se reported approval; ye Salman ke apne likhe lafz nahi hain, unki apni tasdeeq WhatsApp par alag se ho sakti hai). Pehle ka Rs 2,000 tentative price ab replace ho gaya hai.

Abhi pending: **setup fee** (products aur suppliers load karne ki) aur **service shuru hone ki tareekh**.

NOTES.md mein purana suggestion 39 USD mahina tha, jo Salman ke budget se bohat zyada hai, is liye wo is client ke liye nahi chalta.

Price ke peeche kharcha (estimates, current pricing Cloudflare aur Neon ke pages se check karni hai, maine abhi nahi dekhi): Cloudflare Workers (agar paid plan lena pade to wo kai Workers mein shared hota hai), Neon, aur Hyperdrive, D1, KV, Durable Object (is size par included hissa). Mera khayal hai ke ek chhote client ka infrastructure kharcha is price se kaafi kam rahega, lekin ye number dekh kar likhna hai.

Final monthly price: Rs 3,000 (Naila ki reported approval, 12 Dec). Setup fee: pending. Service start date: pending.

## 4. Demo feedback
Demo ki tareekh: 12 December 2026, WhatsApp call (28 minute) par screen share. Naila ne Claude mein Stockroom Step 21 se wohi sawal poochay jo Salman ke 5 tests se bane hain. Sample data stationery ka tha (cement ka nahi), ye Salman ko pehle bataya gaya.
Naila ke mutabiq Salman ne kaha ke wohi sawal kar lein, product se farq nahi padta, use sirf natija dekhna hai; jab software banega to wo unki apni product hogi, abhi sirf demo dekhna tha.
Un ke apne comments (kya pasand aaya, kya badalna hai): abhi likhne baaqi hain, Salman ke apne lafz milne par yahan likhe jayenge.

[Draft, tasdeeq baaqi] 12 December ko Naila ne Salman ke naam se 5 baaton ka ek khulasa bheja. Ye Salman ke apne lafz nahi lagte (jaise "Client acceptance: confirmation pending" kisi reviewer ka likha hua lagta hai), is liye maine ise Salman ke column mein nahi likha. Khulasa ye kehta hai:
1. Kam stock ki list uski zaroorat se milti hai, apne products load hone par cement, sariya aur fittings isi tarah dekhna chahega.
2. Toota hua maal alag reason se record hona kaam ka hai; quantity aur unit saaf honi chahiye taake pieces aur boxes mein ghalti na ho.
3. Final order uski ijazat se submit ho; screen par saaf likha ho ke sirf system mein submitted hua hai, supplier ko message nahi gaya.
4. Staff ko stock aur entries ka access chahiye, rate aur total nahi; staff ki live entry aur baaqi restricted actions ke tests baaqi hain.
5. System ko apne products ke saath trial karna; Rs 3,000 mahina price par Naila ne bataya ke Salman razi hain (reported, Salman ke apne lafz nahi); setup fee, start date aur purchase commitment pending hain.
Jab Salman khud ye confirm karega (apne lafz mein), tab ye Salman ki raay ke column mein jayega.

Demo ke baad do cheezein theek ki gayin (11 aur 12 Dec ke commit): list_products ke likhe jawab mein ab unit bhi aati hai, aur submit ke jawab mein saaf likha hai ke supplier ko kuch nahi bheja gaya. Ye deploy aur dobara live test ke baad hi "theek" kahenge.

## 5. Acceptance tests (un ke lafzon mein)
Ye 5 tests Salman ki apni baaton se bane hain. "Demo mein natija" wo hai jo screen par dikha (Naila ne Claude mein chalaya). Salman ki apni raay (passed ya failed) abhi nahi mili, is liye us ka alag column khali hai.

| # | Test (unke lafzon mein) | Demo mein natija (12 Dec) | Salman ki raay | Note |
| --- | --- | --- | --- | --- |
| 1 | Main poochhun "kya khatam ho raha hai" aur cement jaisi kam hone wali cheezein dikhein. | Passed. 9 cheezein reorder point par ya neeche dikhin, sab se kam stock wali sab se oopar. | abhi nahi mili | Data stationery ka tha. |
| 2 | Staff stock ki entry kare (aaya aur bika hua maal), lekin purchase rate aur munafa usse nazar na aaye. | Passed (technical, live 12 Dec, staff account, deployed version 083d9b40). Staff ne PO-1018 receive kiya (stock +10, T3b/T3c) aur 2 pcs ki sale likhi (32 se 30, T4). Kisi jawab mein rate ya total nahi aaya. | abhi nahi mili | Saboot: `evidence/T3*.png`, `T4*.png`. Raw jawab mein bhi paisa nahi, ye `money.test.ts` mein text aur structured data dono par check hota hai. |
| 3 | Staff rate na badal sake aur entry delete na kar sake. | Aadha, is ka sach yahi hai. Rate badalne ya entry mitane ka tool kisi ke liye bhi nahi hai (live mein Claude ne admin account se bhi "ye main nahi kar sakta" kaha); database mein connector role ko stock_movements par UPDATE/DELETE aur products/suppliers par UPDATE ki ijazat nahi (test mein check). Ye staff ki role-based rukawat nahi, sab ke liye rukawat hai. Staff ka count galat ho to correction nayi entry se judti hai (T7). | abhi nahi mili | Isko "staff entry delete nahi kar sakta" ka saboot na samjhein; delete ka feature maujood hi nahi. |
| 4 | Toota ya kharab maal alag record ho aur stock mein dikhe. | Passed. 11 Dec: PEN-BK-10 14 se 12. 12 Dec staff account: BIN-DSK-OR 30 se 29 pcs, reason "damaged" (T6a). | abhi nahi mili | Testing ke dauran ek damaged entry do baar ban gayi (test ka message do baar diya gaya tha, server ki duplication nahi). Net -1 karne ke liye +1 adjustment judi (T6b, T7). Teeno entries record mein mojood hain. |
| 5 | Cement bags, sariya ka weight aur pipes ki length alag unit mein nazar aaye, aur final order main khud submit karun. | Passed (technical, live 12 Dec). Har jawab mein quantity ke saath unit likhi aati hai ("22 pcs"). Box likhne par (product pcs mein hai) server ne reject kiya, "Nothing was recorded", stock 29 pcs raha, koi naya movement nahi (T5). Submit sirf admin kar sakta hai: staff ko 403, order draft raha (T1); admin ke liye order ka number type karna zaroori, galat lafz par submit nahi hua (T2b), sahi par submitted (T2c). | abhi nahi mili | Jawab mein likha aata hai "Order ka status submitted hua; supplier ko message nahi bheja gaya". |


## Staff (member) kya kar sakta hai aur kya nahi (code aur tests ke mutabiq, 12 Dec)

Ye table sirf technical hai. Live test ke natije alag likhe jayenge; Salman ki manzoori is se alag hai.

| Kaam | Staff (member) | Malik (admin) | Kaise rokta hai |
| --- | --- | --- | --- |
| Stock dekhna (sirf quantity aur unit) | Haan | Haan, rate aur total bhi | Server paise hata deta hai (`money.ts`) |
| Sale, aaya hua maal, wapsi ki entry | Haan | Haan | |
| Damaged (toota hua) ki entry | Haan | Haan | Alag record, sale nahi gina jata |
| Count correction (adjustment) | Haan | Haan | Nayi entry judti hai (galat ho to ulti entry); purani entry mitati nahi |
| Draft order banana, draft cancel karna | Haan | Haan | |
| Submitted order ka maal receive karna | Haan | Haan | Stock barhta hai |
| Order submit karna (final) | Nahi, 403, order draft rahta hai | Haan, order ka number type karke | Tool aur `submitPo` dono mein role check; approval limit 0 ho tab bhi |
| Submitted order cancel karna | Nahi | Haan, number type karke | |
| Settings, member invite/remove, audit log, playbook | Nahi | Haan | |

Do alag baatein: (1) "Entry delete" yani purani entry mitana kisi ke liye bhi supported nahi hai, na koi tool hai, na database mein connector role ko UPDATE ya DELETE ki ijazat (migration 0006 aur 0002, test mein check). Ye staff ki authorization ka saboot nahi, balki "kisi ke liye nahi" hai. (2) Rate badalne ka bhi koi tool nahi, aur database ab products aur suppliers par UPDATE nahi hone deta (sirf `active` column, row lock ke liye).


## Live technical tests, 12 Dec 2026 (deployed version 083d9b40, Worker learn-mcp-step-21)

Ye technical natije hain; Salman ki manzoori ya price ki baat in se alag hai. Har test ka screenshot `evidence/` mein hai (doosre tabs aur unrelated cheezein dhundli ki gayi hain). Staff = Edge, member account. Admin = Chrome, admin account.

| ID | Test | Natija | Saboot |
| --- | --- | --- | --- |
| T1 | Staff submit PO-1018 (draft, approval limit 0) | 403 "only for company admins", order draft raha, number type karne ka sawal nahi aaya | T1a, T1b, T1c |
| T2a | Admin submit, box mein galat lafz "yes" | Submit nahi hua, order draft raha | T2a, T2b |
| T2b | Admin submit, sahi number PO-1018 | Submitted; "supplier ko message nahi bheja gaya" | T2c |
| T3 | Staff PO-1018 receive | Stock 22 se 32 pcs, koi paisa nahi | T3a, T3b, T3c |
| T4 | Staff sale 2 pcs | 32 se 30 pcs | T4 |
| T5 | Staff damaged "box" (product pcs mein) | Server ne reject kiya (naya wording deploy ke baad dobara: 083d9b40), stock 29 pcs, koi naya movement nahi | T5a (purana wording), T5b, T5c, T5d |
| T6 | Staff damaged 1 pcs | Entry bani (reason damaged). Test ka message do baar jane se do entries banin (30 se 28), ye test ki duplicate hidayat thi | T6a, T6b |
| T7 | Staff +1 adjustment (correction) | 28 se 29 pcs, nayi entry judi, purani entries record mein rahin | T7a, T7b |
| T8 | Staff settings badlay, audit log parhe | Dono par 403 (server ka jawab, Claude ka apna inkaar nahi) | T8a, T8b |

Test T1 ke liye maine ek aur cheez note ki: Claude ki tool list mein staff ko admin-wale tools bhi dikhte hain (listing), magar server har call par role check karta hai (T8). Tool ki purani description claude.ai mein cache rehti hai, isliye connector dobara add karne par naya text dikhega.
