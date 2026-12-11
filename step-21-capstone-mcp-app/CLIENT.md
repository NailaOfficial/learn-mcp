# CLIENT.md

Is file mein sirf wohi likha hai jo asal mein hua. Section 4 (demo) aur section 5 ke results demo ke baad bharne hain.

## Client
Naam: Salman Rashid
Business: building material ki dukaan (cement, sariya, eent, rait, bajri, pipes aur fittings)
Kitne log, kitni cheezein: 2 se 3 log stock dekhte hain; 200 se 1000 cheezein
Tareekh: 11 December 2026
Kaise baat hui: online sawalnama (naam ke saath jawab) aur phir WhatsApp par 3 sawal. Ye 30 minute ki live call nahi thi, likhe hue jawab the.

## 1. Discovery notes (interview)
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
- Un ke apne lafzon mein:
  - "Cement kabhi kam par jata hai aur customer ka poora order nahi de pate."
  - "Staff mujhe kami bata deta hai, lekin salesman ko final order main khud deta hoon."
  - "Purchase rate, supplier ki payment aur munafa sirf mujhe nazar aaye."
  - "Stock ki entry staff kar sake, lekin rate badalne ya entry delete karne ki ijazat mere paas ho."

## 2. Proposal (ek page)
**Scope (kya milega):**
- Stock dekhna: har cheez ki quantity, kya kam hai, kya order par hai (Claude ya ChatGPT mein poochh kar).
- Haftay ka reorder: kam hone wali cheezon ki list supplier ke hisab se, aur usse purchase order ka draft.
- Staff stock ki entry kar sake: aaya hua maal, bika hua maal, wapas aaya hua maal, aur correction.
- Salman (malik) final purchase order submit kare. Ek hadd (approval limit) se bade order sirf malik submit kare.
- Har cheez ki apni unit (bag, kg, foot) taake cement, sariya aur pipes ka hisab alag rahe.
- Staff ko sirf stock dikhe; malik ko baqi sab.

**Salman ki do baaton ke liye code mein do badlav kiye gaye (11 December 2026, tests ke saath; abhi deploy aur Claude mein live test nahi hua):**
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

Proposal ke liye **tentative price: Rs 2,000 mahina**. Ye sirf mera tajweez kiya hua price hai, **Salman ne ise abhi qubool nahi kiya**. Setup fee (products aur suppliers load karne ki) aur final price cost estimate aur Salman ki asli tasdeeq (validation) ke baad tay hogi.

NOTES.md mein purana suggestion 39 USD mahina tha, jo Salman ke budget se bohat zyada hai, is liye wo is client ke liye nahi chalta.

Price ke peeche kharcha (estimates, current pricing Cloudflare aur Neon ke pages se check karni hai, maine abhi nahi dekhi): Cloudflare Workers (agar paid plan lena pade to wo kai Workers mein shared hota hai), Neon, aur Hyperdrive, D1, KV, Durable Object (is size par included hissa). Mera khayal hai ke ek chhote client ka infrastructure kharcha is price se kaafi kam rahega, lekin ye number dekh kar likhna hai.

Final price (Salman se baat ke baad): ____

## 4. Demo feedback
Demo ki tareekh: (abhi nahi hua)
Un ke comments (kya pasand aaya, kya samajh nahi aaya, kya badalna hai):

## 5. Acceptance tests (un ke lafzon mein)
Ye 5 tests Salman ki apni baaton se bane hain. Result demo ke baad, jab wo khud try kare, tab bharna hai.

| # | Test (unke lafzon mein) | Result (passed ya failed) | Note |
| --- | --- | --- | --- |
| 1 | Main poochhun "kya khatam ho raha hai" aur cement jaisi kam hone wali cheezein dikhein. | | |
| 2 | Staff stock ki entry kare (aaya aur bika hua maal), lekin purchase rate aur munafa usse nazar na aaye. | | |
| 3 | Staff rate na badal sake aur entry delete na kar sake. | | |
| 4 | Toota ya kharab maal alag record ho aur stock mein dikhe. | | |
| 5 | Cement bags, sariya ka weight aur pipes ki length alag unit mein nazar aaye, aur final order main khud submit karun. | | |
