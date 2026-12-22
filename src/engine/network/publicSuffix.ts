import { PUBLIC_SUFFIX_RULES } from './publicSuffixData';

/**
 * 补充公共后缀表。
 *
 * 主体数据来自 publicSuffixData.ts 的 Public Suffix List 完整快照；这里保留早期
 * 内置的常见多段后缀与多租户托管后缀，避免快照未收录或后续移除时 Cookie 域判定回退。
 */
const PUBLIC_SUFFIX_DATA = `
com.cn net.cn org.cn gov.cn edu.cn ac.cn mil.cn
com.hk org.hk edu.hk gov.hk net.hk idv.hk
com.tw org.tw edu.tw gov.tw net.tw mil.tw idv.tw game.tw club.tw ebiz.tw
com.mo org.mo edu.mo gov.mo net.mo
co.jp or.jp ne.jp ac.jp go.jp ed.jp gr.jp lg.jp ad.jp
co.kr or.kr ne.kr go.kr ac.kr re.kr pe.kr mil.kr
com.sg org.sg edu.sg gov.sg net.sg per.sg
com.my org.my edu.my gov.my net.my mil.my name.my
co.uk org.uk ac.uk gov.uk ltd.uk pls.uk net.uk me.uk plc.uk sch.uk nhs.uk police.uk mod.uk mil.uk
com.au net.au org.au edu.au gov.au asn.au id.au
co.nz net.nz org.nz govt.nz ac.nz school.nz geek.nz gen.nz kiwi.nz maori.nz iwi.nz mil.nz
co.in net.in org.in firm.in gen.in ind.in ac.in edu.in gov.in res.in nic.in
co.id or.id ac.id go.id mil.id net.id web.id my.id biz.id sch.id
co.th or.th ac.th go.th in.th mi.th net.th
com.vn net.vn org.vn edu.vn gov.vn int.vn ac.vn biz.vn info.vn name.vn pro.vn health.vn
com.ph net.ph org.ph gov.ph edu.ph mil.ph ngo.ph
com.mx org.mx gob.mx edu.mx net.mx
com.ar net.ar org.ar gob.ar edu.ar gov.ar mil.ar tur.ar
com.co net.co org.co edu.co gov.co mil.co nom.co
com.pe net.pe org.pe edu.pe gob.pe mil.pe nom.pe
go.cl gov.cl edu.cl mil.cl
com.uy net.uy org.uy edu.uy gub.uy mil.uy
com.py net.py org.py edu.py gov.py mil.py
com.bo net.bo org.bo edu.bo gov.bo gob.bo mil.bo
com.ec net.ec org.ec edu.ec gov.ec gob.ec mil.ec
com.ve net.ve org.ve edu.ve gov.ve mil.ve co.ve
com.gt net.gt org.gt edu.gt gob.gt mil.gt
com.sv net.sv org.sv edu.sv gob.sv mil.sv
com.hn net.hn org.hn edu.hn gob.hn mil.hn
com.ni net.ni org.ni edu.ni gob.ni mil.ni
co.cr or.cr ac.cr ed.cr go.cr fi.cr sa.cr
com.pa net.pa org.pa edu.pa gob.pa mil.pa
com.do net.do org.do edu.do gob.do mil.do
com.pr net.pr org.pr edu.pr gov.pr
com.tr net.tr org.tr biz.tr info.tr av.tr dr.tr bel.tr pol.tr gen.tr edu.tr gov.tr k12.tr name.tr tel.tr web.tr
co.il org.il net.il ac.il gov.il moshav.il k12.il idf.il muni.il
com.sa net.sa org.sa gov.sa edu.sa med.sa pub.sa sch.sa
co.ae net.ae org.ae gov.ae ac.ae sch.ae mil.ae blog.ae
com.eg net.eg org.eg edu.eg gov.eg mil.eg sci.eg
co.za org.za edu.za gov.za net.za ac.za web.za mil.za nom.za
com.ng org.ng edu.ng gov.ng net.ng mil.ng sch.ng
co.ke or.ke ne.ke go.ke ac.ke sc.ke me.ke mobi.ke info.ke
co.ma net.ma org.ma gov.ma ac.ma press.ma
com.pk net.pk org.pk edu.pk gov.pk gob.pk mil.pk ac.pk gok.pk gop.pk
com.bd net.bd org.bd edu.bd gov.bd ac.bd mil.bd
com.lk org.lk edu.lk gov.lk net.lk mil.lk sch.lk
com.np org.np edu.np gov.np net.np mil.np
com.ru net.ru org.ru pp.ru msk.ru spb.ru
com.ua net.ua org.ua edu.ua gov.ua in.ua kiev.ua
com.by net.by org.by gov.by edu.by mil.by
com.kz net.kz org.kz edu.kz gov.kz mil.kz
com.pl net.pl org.pl info.pl biz.pl edu.pl gov.pl mil.pl
co.hu org.hu info.hu priv.hu sport.hu tm.hu 2000.hu agrar.hu bolt.hu casino.hu city.hu film.hu forum.hu games.hu hotel.hu media.hu news.hu reklam.hu shop.hu suli.hu video.hu
com.ro org.ro tm.ro nt.ro nom.ro info.ro rec.ro arts.ro firm.ro store.ro www.ro
com.bg org.bg net.bg edu.bg gov.bg mil.bg
co.rs org.rs edu.rs gov.rs in.rs ac.rs
com.hr from.hr iz.hr name.hr
com.lv net.lv org.lv edu.lv gov.lv mil.lv id.lv asn.lv conf.lv
com.ee org.ee pri.ee aip.ee edu.ee gov.ee lib.ee med.ee fie.ee
asso.fr com.fr nom.fr prd.fr presse.fr tm.fr gouv.fr
com.es nom.es org.es gob.es edu.es
gov.it edu.it
com.pt org.pt edu.pt gov.pt net.pt nome.pt
com.gr org.gr net.gr edu.gr gov.gr mil.gr
com.cy net.cy org.cy pro.cy name.cy ekloges.cy tm.cy ltd.cy biz.cy press.cy po.cy mil.cy
com.mt org.mt net.mt edu.mt gov.mt
co.at or.at gv.at ac.at
gc.ca qc.ca on.ca
com.ly net.ly org.ly gov.ly edu.ly
com.dz net.dz org.dz gov.dz edu.dz
co.ao it.ao ed.ao gv.ao pb.ao
co.zm org.zm gov.zm net.zm
co.zw org.zw gov.zw
com.gh org.gh gov.gh edu.gh
co.ug or.ug ac.ug sc.ug go.ug
co.tz or.tz ac.tz go.tz ne.tz
co.bw org.bw
com.na co.na org.na
co.mz org.mz gov.mz edu.mz
com.fj org.fj ac.fj gov.fj
com.pg org.pg edu.pg gov.pg
com.sb edu.sb org.sb
com.ws org.ws net.ws
co.ck org.ck edu.ck gov.ck
com.bn edu.bn gov.bn org.bn
com.kh edu.kh org.kh net.kh gov.kh
com.la org.la
com.mm org.mm
com.uz co.uz
com.ge org.ge edu.ge gov.ge
com.az net.az org.az edu.az gov.az
com.am net.am org.am
com.af org.af net.af edu.af gov.af
com.et org.et edu.et gov.et net.et
com.cm net.cm co.cm
com.ci co.ci
com.sn co.sn
com.ml com.bf com.ne com.td com.cd com.cg com.ga com.bj com.tg com.gn
com.sl com.lr com.gm com.so com.rw com.bi com.mw com.sz com.ls com.mg
com.mu com.sc com.cv com.st com.gq com.km com.dj com.er com.ss
com.br
`;

/**
 * PSL 私有段中的多租户托管后缀：同一后缀下由不相关用户各自占用子域，
 * 必须按公共后缀处理，否则 a.github.io 与 b.github.io 会共用 Cookie 桶。
 */
const PRIVATE_SUFFIX_DATA = `
github.io gitlab.io vercel.app netlify.app pages.dev workers.dev web.app
firebaseapp.com appspot.com herokuapp.com blogspot.com cloudfront.net
onrender.com surge.sh glitch.me repl.co wixsite.com
`;

const NORMAL_SUFFIXES = new Set<string>();
const WILDCARD_SUFFIXES = new Set<string>();
const EXCEPTION_SUFFIXES = new Set<string>();

/** 解析公共后缀规则：`*.ck` 为通配，`!www.ck` 为例外，其余为普通后缀 */
function addSuffixRules(data: string): void {
  data.split(/\s+/).forEach((raw) => {
    const rule = raw.trim().toLowerCase();

    if (!rule) {
      return;
    }

    if (rule.startsWith('!')) {
      EXCEPTION_SUFFIXES.add(rule.slice(1));
      return;
    }

    if (rule.startsWith('*.')) {
      WILDCARD_SUFFIXES.add(rule.slice(2));
      return;
    }

    NORMAL_SUFFIXES.add(rule);
  });
}

let suffixRulesReady = false;

/** 首次匹配前构建规则表；同步完成，重复调用直接返回 */
function ensureSuffixRules(): void {
  if (suffixRulesReady) {
    return;
  }

  // 先置位再填充：构建中途异常也不重复尝试，避免每次匹配都重跑半程。
  suffixRulesReady = true;
  addSuffixRules(PUBLIC_SUFFIX_RULES);
  addSuffixRules(PUBLIC_SUFFIX_DATA);
  addSuffixRules(PRIVATE_SUFFIX_DATA);
}

/**
 * 返回主机命中的公共后缀（含单段 TLD）；未命中返回空串。
 *
 * 按 Public Suffix List 算法匹配：例外规则优先，普通与通配规则取最长匹配，
 * 段数不设上限（列表中包含五段以上的规则）。
 */
export function matchPublicSuffix(host: string): string {
  const labels = host.trim().toLowerCase().split('.').filter(Boolean);

  if (labels.length === 0) {
    return '';
  }

  ensureSuffixRules();

  // 例外规则优先：!www.ck 表示 www.ck 的公共后缀是 ck
  for (let length = labels.length; length >= 2; length -= 1) {
    if (EXCEPTION_SUFFIXES.has(labels.slice(-length).join('.'))) {
      return labels.slice(-(length - 1)).join('.');
    }
  }

  for (let length = labels.length; length >= 1; length -= 1) {
    const candidate = labels.slice(-length).join('.');

    if (NORMAL_SUFFIXES.has(candidate)) {
      return candidate;
    }

    // 通配规则 *.ck：任意 bar.ck 都是公共后缀
    if (length >= 2 && WILDCARD_SUFFIXES.has(labels.slice(-(length - 1)).join('.'))) {
      return candidate;
    }
  }

  return '';
}

/** 主机本身是否就是公共后缀（例如 com、co.uk、notion.site） */
export function isPublicSuffixHost(host: string): boolean {
  const labels = host.trim().toLowerCase().split('.').filter(Boolean);

  if (labels.length === 0) {
    return false;
  }

  return matchPublicSuffix(host) === labels.join('.');
}
