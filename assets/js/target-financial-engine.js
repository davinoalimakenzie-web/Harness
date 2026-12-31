/* =========================================================
   target-financial-engine.js — Mesin Kalkulasi & Simulasi Closed-Loop
   - Membaca transaksi aktif Cashflow Alima secara murni (read-only)
   - Menghitung Auto-Split All Pemasukan (55/15/15/5/10%):
     Out Harian 55%, Kebutuhan Anak 15%, Support Bulanan 15%,
     Out Tak Terduga 5%, Kas Wajib 10% (Darurat 5% + Sedekah 5%)
   - Menghitung Pagar Pengaman Limit Harian (Anti-Bocor Out Harian)
   - Menghasilkan simulasi non-destruktif untuk Auto-Sweep Anak,
     Buffer Pajak/Servis Support Bulanan, & Rebalance Defisit
   ========================================================= */
(function (w) {
  'use strict';

  function normStr(s) {
    return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  }

  function daysInMonth(ym) {
    var parts = String(ym || '').split('-');
    var y = parseInt(parts[0], 10);
    var m = parseInt(parts[1], 10);
    if (!y || !m || m < 1 || m > 12) return 30;
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
  }

  function shiftYM(ym, delta) {
    var parts = String(ym || '').split('-');
    var y = parseInt(parts[0], 10) || 2026;
    var m = parseInt(parts[1], 10) || 1;
    var d = new Date(Date.UTC(y, m - 1 + delta, 1));
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0');
  }

  function monthsDiff(fromYM, toYM) {
    if (!/^\d{4}-\d{2}$/.test(fromYM) || !/^\d{4}-\d{2}$/.test(toYM)) return 0;
    var fy = parseInt(fromYM.slice(0, 4), 10);
    var fm = parseInt(fromYM.slice(5, 7), 10);
    var ty = parseInt(toYM.slice(0, 4), 10);
    var tm = parseInt(toYM.slice(5, 7), 10);
    return (ty - fy) * 12 + (tm - fm);
  }

  function remainingDaysInfo(ym, todayStr) {
    var totalDays = daysInMonth(ym);
    var todayYM = String(todayStr || '').slice(0, 7);
    if (ym < todayYM) {
      return {
        totalDays: totalDays,
        dayOfMonth: totalDays,
        remainingDays: 1,
        tomorrowDays: 0,
        periodState: 'past'
      };
    }
    if (ym > todayYM) {
      return {
        totalDays: totalDays,
        dayOfMonth: 0,
        remainingDays: totalDays,
        tomorrowDays: Math.max(1, totalDays - 1),
        periodState: 'future'
      };
    }
    var dom = Math.min(totalDays, Math.max(1, parseInt(String(todayStr || '').slice(8, 10), 10) || 1));
    var rem = Math.max(1, totalDays - dom + 1);
    var tmr = Math.max(0, totalDays - dom);
    return {
      totalDays: totalDays,
      dayOfMonth: dom,
      remainingDays: rem,
      tomorrowDays: tmr,
      periodState: 'current'
    };
  }

  function classifyTx(tx) {
    if (!tx || tx.deleted_at) return null;
    var amt = Math.max(0, Math.round(Number(tx.amount) || 0));
    if (!amt) return null;
    var g = normStr(tx.group);
    var sub = normStr(tx.sub);
    var dt = String(tx.transaction_date || tx.date || '').slice(0, 10);
    var ym = dt.slice(0, 7);

    if (tx.type === 'in') {
      if (g === 'income ali' || sub === 'gaji intika' || sub === 'service hp' || sub === 'servis hp' || sub === 'jastip') {
        var aliSub = 'Lainnya';
        if (sub.indexOf('gaji') >= 0) aliSub = 'Gaji Intika';
        else if (sub.indexOf('servi') >= 0) aliSub = 'Service HP';
        else if (sub.indexOf('jastip') >= 0) aliSub = 'Jastip';
        else if (tx.sub) aliSub = tx.sub;
        return { kind: 'in', source: 'income_ali', subKey: aliSub, amount: amt, date: dt, ym: ym, tx: tx };
      }
      if (g === 'income hima' || sub === 'riasan' || sub === 'rias' || sub === 'roncelia' || sub === 'ronce') {
        var himaSub = 'Lainnya';
        if (sub.indexOf('rias') >= 0) himaSub = 'Riasan';
        else if (sub.indexOf('ronce') >= 0) himaSub = 'Roncelia';
        else if (tx.sub) himaSub = tx.sub;
        return { kind: 'in', source: 'income_hima', subKey: himaSub, amount: amt, date: dt, ym: ym, tx: tx };
      }
      return {
        kind: 'in',
        source: 'rejeki',
        subKey: tx.sub || tx.note || tx.group || 'Rejeki Tak Terduga',
        amount: amt,
        date: dt,
        ym: ym,
        tx: tx
      };
    }

    // Expense (out)
    if ((g === 'out harian' && sub !== 'belanja dapur') || sub === 'out ali' || sub === 'out hima' || sub === 'keluarga') {
      var hSub = 'Lainnya';
      if (sub.indexOf('ali') >= 0) hSub = 'Out Ali';
      else if (sub.indexOf('hima') >= 0) hSub = 'Out Hima';
      else if (sub.indexOf('keluarga') >= 0) hSub = 'Keluarga';
      else if (tx.sub) hSub = tx.sub;
      return { kind: 'out', bucket: 'out_harian', subKey: hSub, amount: amt, date: dt, ym: ym, tx: tx };
    }
    if (g === 'kebutuhan anak' || sub === 'daffa' || sub === 'vino' || sub === 'theo') {
      var aSub = 'Lainnya';
      if (sub.indexOf('daffa') >= 0) aSub = 'Daffa';
      else if (sub.indexOf('vino') >= 0) aSub = 'Vino';
      else if (sub.indexOf('theo') >= 0) aSub = 'Theo';
      else if (tx.sub) aSub = tx.sub;
      return { kind: 'out', bucket: 'kebutuhan_anak', subKey: aSub, amount: amt, date: dt, ym: ym, tx: tx };
    }
    if (g === 'support bulanan' || sub === 'belanja dapur' || sub === 'pajak' || sub === 'bensin' || sub === 'kesehatan' ||
        sub === 'servis motor' || sub === 'token listrik' || sub === 'kuota' || sub === 'wifi/kuota' || sub === 'galon' || sub === 'gas') {
      var sSub = 'Lainnya';
      if (sub.indexOf('dapur') >= 0) sSub = 'Belanja Dapur';
      else if (sub.indexOf('pajak') >= 0) sSub = 'Pajak';
      else if (sub.indexOf('bensin') >= 0) sSub = 'Bensin';
      else if (sub.indexOf('kesehatan') >= 0) sSub = 'Kesehatan';
      else if (sub.indexOf('servis') >= 0) sSub = 'Servis Motor';
      else if (sub.indexOf('token') >= 0 || sub.indexOf('listrik') >= 0) sSub = 'Token Listrik';
      else if (sub.indexOf('kuota') >= 0 || sub.indexOf('wifi') >= 0) sSub = 'Wifi/Kuota';
      else if (sub === 'galon') sSub = 'Galon';
      else if (sub === 'gas') sSub = 'Gas';
      else if (tx.sub) sSub = tx.sub;
      return { kind: 'out', bucket: 'support_bulanan', subKey: sSub, amount: amt, date: dt, ym: ym, tx: tx };
    }
    return {
      kind: 'out',
      bucket: 'out_tak_terduga',
      subKey: tx.sub || tx.note || tx.group || 'Out Tak Terduga',
      amount: amt,
      date: dt,
      ym: ym,
      tx: tx
    };
  }

  function normalizeRatios(raw) {
    var r = Object.assign({ harian: 55, anak: 15, support: 15, takTerduga: 5, darurat: 10 }, raw || {});
    var sum = (Number(r.harian) || 0) + (Number(r.anak) || 0) + (Number(r.support) || 0) +
              (Number(r.takTerduga) || 0) + (Number(r.darurat) || 0);
    if (sum <= 0) {
      return { harian: 55, anak: 15, support: 15, takTerduga: 5, darurat: 10, kasWajib: 10 };
    }
    var harian = Math.round((Number(r.harian) || 0) * 100 / sum);
    var anak = Math.round((Number(r.anak) || 0) * 100 / sum);
    var support = Math.round((Number(r.support) || 0) * 100 / sum);
    var takTerduga = Math.round((Number(r.takTerduga) || 0) * 100 / sum);
    var kasWajib = Math.max(0, 100 - (harian + anak + support + takTerduga));
    return {
      harian: harian,
      anak: anak,
      support: support,
      takTerduga: takTerduga,
      darurat: kasWajib,
      kasWajib: kasWajib
    };
  }

  function computeMonthSummary(classifiedList, ym, ratios, reservePct, todayStr) {
    var incAli = 0, incHima = 0, incRejeki = 0;
    var aliSubs = { 'Gaji Intika': 0, 'Service HP': 0, 'Jastip': 0, 'Lainnya': 0 };
    var himaSubs = { 'Riasan': 0, 'Roncelia': 0, 'Lainnya': 0 };

    var outHarian = 0, outAnak = 0, outSupport = 0, outTakTerduga = 0;
    var harianSubs = { 'Out Ali': 0, 'Out Hima': 0, 'Keluarga': 0, 'Lainnya': 0 };
    var anakSubs = { 'Daffa': 0, 'Vino': 0, 'Theo': 0, 'Lainnya': 0 };
    var supportSubs = { 'Belanja Dapur': 0, 'Pajak': 0, 'Bensin': 0, 'Kesehatan': 0, 'Servis Motor': 0, 'Token Listrik': 0, 'Wifi/Kuota': 0, 'Galon': 0, 'Gas': 0, 'Lainnya': 0 };

    var harianCount = 0, anakCount = 0, supportCount = 0, takTerdugaCount = 0;
    var harianByDate = {};

    classifiedList.forEach(function (c) {
      if (c.ym !== ym) return;
      if (c.kind === 'in') {
        if (c.source === 'income_ali') {
          incAli += c.amount;
          aliSubs[c.subKey] = (aliSubs[c.subKey] || 0) + c.amount;
        } else if (c.source === 'income_hima') {
          incHima += c.amount;
          himaSubs[c.subKey] = (himaSubs[c.subKey] || 0) + c.amount;
        } else {
          incRejeki += c.amount;
        }
      } else {
        if (c.bucket === 'out_harian') {
          outHarian += c.amount;
          harianCount++;
          harianSubs[c.subKey] = (harianSubs[c.subKey] || 0) + c.amount;
          harianByDate[c.date] = (harianByDate[c.date] || 0) + c.amount;
        } else if (c.bucket === 'kebutuhan_anak') {
          outAnak += c.amount;
          anakCount++;
          anakSubs[c.subKey] = (anakSubs[c.subKey] || 0) + c.amount;
        } else if (c.bucket === 'support_bulanan') {
          outSupport += c.amount;
          supportCount++;
          supportSubs[c.subKey] = (supportSubs[c.subKey] || 0) + c.amount;
        } else {
          outTakTerduga += c.amount;
          takTerdugaCount++;
        }
      }
    });

    // 1. Auto-split All Pemasukan (Income Ali + Income Hima + Rejeki Tak Terduga)
    //    Baku: 55% Out Harian / 15% Anak / 15% Support / 5% Tak Terduga / 10% Kas Wajib (5% Darurat + 5% Sedekah)
    var totalIncome = incAli + incHima + incRejeki;
    var budgetHarian = Math.round(totalIncome * ratios.harian / 100);
    var budgetAnak = Math.round(totalIncome * ratios.anak / 100);
    var budgetSupport = Math.round(totalIncome * ratios.support / 100);
    var budgetTakTerduga = Math.round(totalIncome * ratios.takTerduga / 100);
    var lockKasWajib = Math.max(0, totalIncome - (budgetHarian + budgetAnak + budgetSupport + budgetTakTerduga));

    // 2. Pembagian Kas Wajib 10% -> Darurat 5% + Sedekah 5%
    var kasDaruratAmount = Math.round(lockKasWajib / 2);
    var kasSedekahAmount = Math.max(0, lockKasWajib - kasDaruratAmount);
    var daruratHalfRatio = Math.round((ratios.darurat / 2) * 10) / 10;
    var sedekahHalfRatio = Math.round((ratios.darurat - daruratHalfRatio) * 10) / 10;

    // 3. Pagar Pengaman Harian (Anti-Bocor Out Harian 55%)
    var daysInfo = remainingDaysInfo(ym, todayStr);
    var todaySpentHarian = daysInfo.periodState === 'current' ? (harianByDate[todayStr] || 0) : 0;
    var spentBeforeToday = outHarian - todaySpentHarian;
    var poolEnteringToday = budgetHarian - spentBeforeToday;
    var dailyLimitToday = daysInfo.periodState === 'future'
      ? Math.round(budgetHarian / Math.max(1, daysInfo.totalDays))
      : Math.max(0, Math.round(poolEnteringToday / Math.max(1, daysInfo.remainingDays)));
    var remainingHarian = budgetHarian - outHarian;
    var tomorrowLimit = daysInfo.tomorrowDays > 0
      ? Math.max(0, Math.round(remainingHarian / daysInfo.tomorrowDays))
      : Math.max(0, remainingHarian);
    var overTodayAmount = (daysInfo.periodState === 'current')
      ? Math.max(0, todaySpentHarian - dailyLimitToday)
      : 0;
    var isOverToday = overTodayAmount > 0;
    var isOverMonthHarian = remainingHarian < 0;

    var harianStatus = 'Belum Ada Pemasukan';
    var harianTone = 'muted';
    if (budgetHarian > 0 || outHarian > 0) {
      if (isOverMonthHarian) {
        harianStatus = 'Over Budget Bulan Ini';
        harianTone = 'danger';
      } else if (isOverToday) {
        harianStatus = 'Melebihi Limit · Jatah Besok Menyusut';
        harianTone = 'warn';
      } else {
        harianStatus = 'Aman Belanja';
        harianTone = 'ok';
      }
    }

    // 4. Kebutuhan Anak (15%) & Simulasi Auto-Sweep
    var remainingAnak = budgetAnak - outAnak;
    var anakSweepSim = Math.max(0, remainingAnak);
    var anakDeficit = Math.max(0, -remainingAnak);

    // 5. Support Bulanan (15%) & Buffer Tahunan (Pajak + Servis Motor)
    var annualHold = Math.round(budgetSupport * reservePct / 100);
    var monthlyRoutineCap = Math.max(0, budgetSupport - annualHold);
    var annualSpent = (supportSubs['Pajak'] || 0) + (supportSubs['Servis Motor'] || 0);
    var routineSpent = outSupport - annualSpent;
    var remainingSupport = budgetSupport - outSupport;
    var bufferIntact = remainingSupport >= annualHold || annualSpent > 0;

    // 6. Out Tak Terduga (5%) sebagai bemper pertama
    var remainingTakTerduga = budgetTakTerduga - outTakTerduga;
    var bumperOverflow = Math.max(0, -remainingTakTerduga);

    // Total surplus / defisit operasional bulan ini (untuk simulasi rebalance bulan berikutnya)
    var opsAllocated = budgetHarian + budgetAnak + budgetSupport + budgetTakTerduga;
    var opsSpent = outHarian + outAnak + outSupport + outTakTerduga;
    var opsNet = opsAllocated - opsSpent;

    return {
      ym: ym,
      daysInfo: daysInfo,
      income: {
        ali: incAli,
        hima: incHima,
        rejeki: incRejeki,
        total: totalIncome,
        aliSubs: aliSubs,
        himaSubs: himaSubs,
        lockKasWajib: lockKasWajib,
        kasDaruratAmount: kasDaruratAmount,
        kasSedekahAmount: kasSedekahAmount
      },
      buckets: {
        harian: {
          ratio: ratios.harian,
          allocated: budgetHarian,
          spent: outHarian,
          remaining: remainingHarian,
          pct: budgetHarian > 0 ? Math.min(999, Math.round(outHarian * 100 / budgetHarian)) : (outHarian > 0 ? 100 : 0),
          count: harianCount,
          subs: harianSubs,
          byDate: harianByDate,
          todaySpent: todaySpentHarian,
          dailyLimitToday: dailyLimitToday,
          tomorrowLimit: tomorrowLimit,
          overTodayAmount: overTodayAmount,
          isOverToday: isOverToday,
          isOverMonth: isOverMonthHarian,
          statusText: harianStatus,
          tone: harianTone
        },
        anak: {
          ratio: ratios.anak,
          allocated: budgetAnak,
          spent: outAnak,
          remaining: remainingAnak,
          pct: budgetAnak > 0 ? Math.min(999, Math.round(outAnak * 100 / budgetAnak)) : (outAnak > 0 ? 100 : 0),
          count: anakCount,
          subs: anakSubs,
          autoSweepSim: anakSweepSim,
          deficit: anakDeficit
        },
        support: {
          ratio: ratios.support,
          allocated: budgetSupport,
          spent: outSupport,
          remaining: remainingSupport,
          pct: budgetSupport > 0 ? Math.min(999, Math.round(outSupport * 100 / budgetSupport)) : (outSupport > 0 ? 100 : 0),
          count: supportCount,
          subs: supportSubs,
          annualReservePct: reservePct,
          annualHold: annualHold,
          monthlyRoutineCap: monthlyRoutineCap,
          annualSpent: annualSpent,
          routineSpent: routineSpent,
          bufferIntact: bufferIntact
        },
        takTerduga: {
          ratio: ratios.takTerduga,
          allocated: budgetTakTerduga,
          spent: outTakTerduga,
          remaining: remainingTakTerduga,
          pct: budgetTakTerduga > 0 ? Math.min(999, Math.round(outTakTerduga * 100 / budgetTakTerduga)) : (outTakTerduga > 0 ? 100 : 0),
          count: takTerdugaCount,
          bumperOverflow: bumperOverflow
        },
        kasWajib: {
          ratio: ratios.darurat,
          daruratRatio: daruratHalfRatio,
          sedekahRatio: sedekahHalfRatio,
          daruratAmount: kasDaruratAmount,
          sedekahAmount: kasSedekahAmount,
          totalLockedThisMonth: lockKasWajib
        },
        darurat: {
          ratio: daruratHalfRatio,
          totalLockedThisMonth: kasDaruratAmount
        }
      },
      opsAllocated: opsAllocated,
      opsSpent: opsSpent,
      opsNet: opsNet
    };
  }

  function analyze(txs, config, selectedYM, todayStr) {
    todayStr = todayStr || (w.Store && w.Store.todayStr ? w.Store.todayStr() : new Date().toISOString().slice(0, 10));
    selectedYM = /^\d{4}-\d{2}$/.test(String(selectedYM || '')) ? selectedYM : todayStr.slice(0, 7);

    var cfg = (config && typeof config === 'object') ? config : {};
    var ratios = normalizeRatios(cfg.splitRatios);
    var reservePct = Math.max(0, Math.min(80, Math.round(Number(cfg.annualSupportReservePct != null ? cfg.annualSupportReservePct : 25))));
    var targetsCfg = Array.isArray(cfg.targets) ? cfg.targets : [];
    var activeHimaId = cfg.activeHimaTargetId || 'tgt-pendidikan';

    var classified = [];
    var allYMsMap = {};
    allYMsMap[selectedYM] = true;
    var prevYM = shiftYM(selectedYM, -1);
    allYMsMap[prevYM] = true;

    (txs || []).forEach(function (tx) {
      var c = classifyTx(tx);
      if (!c) return;
      classified.push(c);
      if (c.ym) allYMsMap[c.ym] = true;
    });

    var current = computeMonthSummary(classified, selectedYM, ratios, reservePct, todayStr);
    var prev = computeMonthSummary(classified, prevYM, ratios, reservePct, todayStr);

    // Hitung akumulasi saldo target dari seluruh bulan <= selectedYM
    var ymListUpToSelected = Object.keys(allYMsMap).filter(function (ym) {
      return ym <= selectedYM;
    }).sort();

    var cumDaruratFlow = 0;
    var cumSedekahFlow = 0;
    var cumAnakSweepSim = 0;
    var cumSupportHold = 0;
    var cumSupportAnnualSpent = 0;
    var activeMonthsWithSavings = 0;

    ymListUpToSelected.forEach(function (ym) {
      var m = (ym === selectedYM) ? current : ((ym === prevYM) ? prev : computeMonthSummary(classified, ym, ratios, reservePct, todayStr));
      cumDaruratFlow += m.buckets.kasWajib.daruratAmount;
      cumSedekahFlow += m.buckets.kasWajib.sedekahAmount;
      cumAnakSweepSim += m.buckets.anak.autoSweepSim;
      cumSupportHold += m.buckets.support.annualHold;
      cumSupportAnnualSpent += m.buckets.support.annualSpent;
      if (m.income.total > 0) activeMonthsWithSavings++;
    });

    // Hitung simulasi defisit bulan lalu
    var prevDeficitAmount = prev.opsNet < 0 ? Math.abs(prev.opsNet) : 0;
    var coveredByHarian = current.buckets.harian.remaining > 0 ? Math.min(prevDeficitAmount, current.buckets.harian.remaining) : 0;
    var remAfterHarian = Math.max(0, prevDeficitAmount - coveredByHarian);
    var coveredByTakTerduga = current.buckets.takTerduga.remaining > 0 ? Math.min(remAfterHarian, current.buckets.takTerduga.remaining) : 0;
    var uncoveredPrevDeficit = Math.max(0, remAfterHarian - coveredByTakTerduga);

    var targetCards = targetsCfg.map(function (t) {
      var isDarurat = (t.kind === 'emergency' || t.id === 'tgt-darurat');
      var isHimaActive = (t.id === activeHimaId);
      var routedFlow = isDarurat ? cumDaruratFlow : 0;
      var thisMonthFlow = isDarurat ? current.buckets.kasWajib.daruratAmount : 0;
      var saved = Math.max(0, Math.round(Number(t.baseSaved) || 0) + routedFlow);
      var goal = Math.max(0, Math.round(Number(t.targetAmount) || 0));
      var pct = goal > 0 ? Math.min(100, Math.round(saved * 100 / goal)) : (saved > 0 ? 100 : 0);
      var remainingToGoal = Math.max(0, goal - saved);

      var monthlyPace = thisMonthFlow > 0
        ? thisMonthFlow
        : (Math.round(Number(t.monthlyPlan) || 0) || (activeMonthsWithSavings > 0 ? Math.round(routedFlow / activeMonthsWithSavings) : 0));

      var estMonthsLeft = remainingToGoal === 0
        ? 0
        : (monthlyPace > 0 ? Math.ceil(remainingToGoal / monthlyPace) : null);

      var deadlineMonths = t.deadlineYM ? monthsDiff(selectedYM, t.deadlineYM) : null;
      var statusText = 'Aman';
      var statusTone = 'ok';
      if (remainingToGoal === 0 && goal > 0) {
        statusText = 'Tercapai';
        statusTone = 'ok';
      } else if (deadlineMonths != null && estMonthsLeft != null && estMonthsLeft > Math.max(1, deadlineMonths)) {
        statusText = 'Perlu Akselerasi';
        statusTone = 'warn';
      } else if (monthlyPace <= 0) {
        statusText = 'Menunggu Setoran';
        statusTone = 'muted';
      }

      // Simulasi tambahan (hanya tampilan, tidak mengubah saldo riil):
      var sweepSimBonus = (!isDarurat && isHimaActive) ? cumAnakSweepSim : 0;

      return {
        id: t.id,
        name: t.name,
        icon: t.icon,
        kind: t.kind,
        color: t.color,
        lockedCore: !!t.lockedCore,
        isDarurat: isDarurat,
        isActiveHimaReceiver: isHimaActive,
        targetAmount: goal,
        baseSaved: Math.round(Number(t.baseSaved) || 0),
        routedFlow: routedFlow,
        savedAmount: saved,
        remainingToGoal: remainingToGoal,
        pct: pct,
        thisMonthFlow: thisMonthFlow,
        monthlyPlan: Math.round(Number(t.monthlyPlan) || 0),
        monthlyPace: monthlyPace,
        estMonthsLeft: estMonthsLeft,
        deadlineYM: t.deadlineYM || '',
        deadlineMonths: deadlineMonths,
        statusText: statusText,
        statusTone: statusTone,
        sweepSimBonus: sweepSimBonus,
        simulatedTotalWithSweep: saved + sweepSimBonus
      };
    });

    // Kumpulkan Peringatan Aktif (untuk tombol Lonceng / Notifikasi di header)
    var alerts = [];
    if (current.buckets.harian.isOverMonth) {
      alerts.push({
        id: 'harian-over-month',
        tone: 'danger',
        title: 'Pos Out Harian Over Budget',
        detail: 'Pengeluaran Out Harian bulan ini melampaui pagu ' + current.buckets.harian.ratio + '%. Pagar otomatis menahan pengambilan dari pos Anak & Kas Wajib.'
      });
    } else if (current.buckets.harian.isOverToday) {
      alerts.push({
        id: 'harian-over-today',
        tone: 'warn',
        title: 'Limit Harian Hari Ini Terlampaui',
        detail: 'Belanja hari ini melebihi limit harian. Jatah harian besok otomatis menyusut menjadi Rp ' +
          fmtNum(current.buckets.harian.tomorrowLimit) + '/hari.'
      });
    }
    if (prevDeficitAmount > 0) {
      alerts.push({
        id: 'prev-deficit',
        tone: 'warn',
        title: 'Simulasi Penutupan Defisit Bulan Lalu',
        detail: 'Bulan lalu tercatat defisit operasional Rp ' + fmtNum(prevDeficitAmount) +
          '. Disimulasikan tertutup dari sisa Out Harian & Bemper Out Tak Terduga.'
      });
    }
    if (current.buckets.takTerduga.bumperOverflow > 0) {
      alerts.push({
        id: 'bumper-overflow',
        tone: 'danger',
        title: 'Bemper Out Tak Terduga (' + current.buckets.takTerduga.ratio + '%) Terlampaui',
        detail: 'Pengeluaran tak terduga melebihi buffer ' + current.buckets.takTerduga.ratio + '% sebesar Rp ' + fmtNum(current.buckets.takTerduga.bumperOverflow) + '.'
      });
    }
    if (current.buckets.anak.autoSweepSim > 0) {
      alerts.push({
        id: 'anak-sweep-sim',
        tone: 'ok',
        title: 'Simulasi Auto-Sweep Kebutuhan Anak',
        detail: 'Sisa saldo operasional anak Rp ' + fmtNum(current.buckets.anak.autoSweepSim) +
          ' siap disimulasikan masuk ke target prioritas di akhir bulan.'
      });
    }

    // Riwayat bulan terpilih lengkap dengan label routing Closed-Loop
    var monthTxs = classified.filter(function (c) {
      return c.ym === selectedYM;
    }).sort(function (a, b) {
      var da = a.date + (a.tx.created_at || '');
      var db = b.date + (b.tx.created_at || '');
      return db.localeCompare(da);
    }).map(function (c) {
      var routingTag = '';
      if (c.kind === 'in') {
        routingTag = 'Auto-Split All Pemasukan (' + ratios.harian + '/' + ratios.anak + '/' + ratios.support + '/' + ratios.takTerduga + '/' + ratios.darurat + '%)';
      } else {
        if (c.bucket === 'out_harian') routingTag = 'Pos Out Harian (' + ratios.harian + '%) · ' + c.subKey;
        else if (c.bucket === 'kebutuhan_anak') routingTag = 'Pos Kebutuhan Anak (' + ratios.anak + '%) · ' + c.subKey;
        else if (c.bucket === 'support_bulanan') routingTag = 'Pos Support Bulanan (' + ratios.support + '%) · ' + c.subKey;
        else routingTag = 'Bemper Out Tak Terduga (' + ratios.takTerduga + '%)';
      }
      return {
        id: c.tx.id,
        type: c.kind,
        sourceOrBucket: c.kind === 'in' ? c.source : c.bucket,
        group: c.tx.group,
        sub: c.tx.sub,
        subKey: c.subKey,
        note: c.tx.note || '',
        amount: c.amount,
        date: c.date,
        routingTag: routingTag,
        raw: c.tx
      };
    });


    // --- Deteksi kebocoran otomatis dari transaksi asli ---
    var catMap={}, smallCount=0, smallAmt=0, subCount=0, subAmt=0, weekendAmt=0, weekendCount=0, totalOutMonth=0;
    var subKw=/langganan|netflix|spotify|youtube|premium|icloud|google one|chatgpt|openai|canva|hosting|domain|server|vpn|disney|vidio|wetv|iqiyi/i;
    classified.forEach(function(c){
      if(c.kind!=='out'||c.ym!==selectedYM) return;
      totalOutMonth+=c.amount;
      var key=(c.tx.group||'Lainnya')+(c.tx.sub?' · '+c.tx.sub:'');
      if(!catMap[key]) catMap[key]={name:key,amount:0,count:0,bucket:c.bucket};
      catMap[key].amount+=c.amount; catMap[key].count++;
      if(c.amount<=50000){smallCount++;smallAmt+=c.amount;}
      var hay=((c.tx.group||'')+' '+(c.tx.sub||'')+' '+(c.tx.note||''));
      if(subKw.test(hay)){subCount++;subAmt+=c.amount;}
      var d=new Date(c.date+'T00:00:00Z'); if(d.getUTCDay()===0||d.getUTCDay()===6){weekendAmt+=c.amount;weekendCount++;}
    });
    var cats=Object.keys(catMap).map(function(k){return catMap[k];}).sort(function(a,b){return b.amount-a.amount;});
    cats.forEach(function(c){c.pctIncome=current.income.total?Math.round(c.amount*100/current.income.total):0;c.avg=c.count?Math.round(c.amount/c.count):0;c.suggestedCut=Math.round(c.amount*0.2);});
    var prevOut=prev.opsSpent, outChangePct=prevOut?Math.round((totalOutMonth-prevOut)*100/prevOut):0;
    var leaks=[];
    if(cats[0]) leaks.push({id:'top-cat',title:'Kategori terbesar: '+cats[0].name,amount:cats[0].amount,detail:cats[0].count+' transaksi, '+cats[0].pctIncome+'% pemasukan bulan ini. Potong 20% saja hemat '+fmtNum(cats[0].suggestedCut)+'.',cut:cats[0].suggestedCut,tone:cats[0].pctIncome>=30?'danger':'warn'});
    if(smallCount>=8) leaks.push({id:'small',title:'Bocor kecil berulang',amount:smallAmt,detail:smallCount+' pengeluaran ≤Rp50.000. Kecil-kecil kalau sering jadi besar. Tahan 1 dari 3 transaksi kecil.',cut:Math.round(smallAmt/3),tone:'warn'});
    if(current.buckets.takTerduga.spent>0) leaks.push({id:'unexpected',title:'Pengeluaran tak terduga / belum terpetakan',amount:current.buckets.takTerduga.spent,detail:current.buckets.takTerduga.count+' transaksi di luar pos utama. Beri kategori jelas agar bisa dibatasi.',cut:Math.round(current.buckets.takTerduga.spent*0.3),tone:current.buckets.takTerduga.bumperOverflow>0?'danger':'warn'});
    if(subAmt>0) leaks.push({id:'subs',title:'Langganan terdeteksi',amount:subAmt,detail:subCount+' transaksi berbau langganan. Audit: yang tidak dipakai 30 hari, berhenti.',cut:subAmt,tone:'warn'});
    if(weekendAmt>0&&totalOutMonth&&weekendAmt/totalOutMonth>0.4) leaks.push({id:'weekend',title:'Pengeluaran akhir pekan tinggi',amount:weekendAmt,detail:Math.round(weekendAmt*100/totalOutMonth)+'% pengeluaran bulan ini jatuh Sabtu-Minggu ('+weekendCount+' transaksi). Buat batas weekend.',cut:Math.round(weekendAmt*0.2),tone:'warn'});
    if(outChangePct>=20) leaks.push({id:'spike',title:'Pengeluaran naik '+outChangePct+'% dari bulan lalu',amount:totalOutMonth-prevOut,detail:'Naik Rp '+fmtNum(totalOutMonth-prevOut)+' dibanding bulan sebelumnya. Cek kategori terbesar dulu.',cut:Math.round((totalOutMonth-prevOut)*0.5),tone:'danger'});
    if(current.buckets.harian.isOverMonth) leaks.push({id:'harian-over',title:'Out Harian melewati pagu',amount:Math.abs(current.buckets.harian.remaining),detail:'Sudah '+current.buckets.harian.pct+'% dari pagu '+current.buckets.harian.ratio+'%. Stop belanja non-pokok sampai bulan berganti.',cut:Math.abs(current.buckets.harian.remaining),tone:'danger'});
    leaks.sort(function(a,b){return b.cut-a.cut;});
    var totalCut=leaks.reduce(function(a,l){return a+(l.cut||0);},0);
    var savingsRate=current.income.total?Math.round((current.income.total-totalOutMonth)*100/current.income.total):0;
    var score=50;
    if(current.income.total>0){score+=Math.max(-30,Math.min(30,savingsRate)); if(current.buckets.harian.isOverMonth)score-=15; if(current.buckets.takTerduga.bumperOverflow>0)score-=10; if(smallCount>=15)score-=5; if(current.income.lockKasWajib>0)score+=5;}
    score=Math.max(0,Math.min(100,Math.round(score)));
    var health={score:score,label:score>=75?'Sehat':score>=55?'Cukup, masih bocor':score>=35?'Rawan bocor':'Darurat bocor',savingsRate:savingsRate,totalOut:totalOutMonth,outChangePct:outChangePct,smallCount:smallCount,smallAmt:smallAmt,subAmt:subAmt,subCount:subCount,categories:cats.slice(0,8),totalCut:totalCut};
    var weeklyPlan=[
      'Hari 1-2: catat semua pengeluaran, jangan hapus yang kecil. Target: tidak ada pengeluaran tanpa kategori.',
      'Hari 3: audit langganan & pengeluaran berulang. Berhenti yang tidak dipakai 30 hari.',
      'Hari 4-5: pakai limit harian Rp '+fmtNum(current.buckets.harian.dailyLimitToday)+' untuk Out Harian. Lewat limit, tunda belanja non-pokok besok.',
      'Hari 6: potong kategori terbesar 20% minggu ini, pindahkan hematnya ke Dana Darurat dulu (pay yourself first).',
      'Hari 7: review 10 menit. Bila dana darurat belum 1x pengeluaran bulanan, investasi ditunda, fokus fondasi.'
    ];
    function fv(monthly,years,annual){var r=annual/12,n=years*12;return r?Math.round(monthly*((Math.pow(1+r,n)-1)/r)):monthly*n;}
    var investSim={monthlyCut:totalCut,y1:fv(totalCut,1,0.06),y3:fv(totalCut,3,0.06),y5:fv(totalCut,5,0.06),note:'Simulasi ilustrasi 6%/tahun, bukan jaminan hasil. Fondasi dulu: dana darurat, utang berbunga tinggi, baru investasi.'};

    return {
      selectedYM: selectedYM,
      prevYM: prevYM,
      todayStr: todayStr,
      ratios: ratios,
      reservePct: reservePct,
      ownerName: cfg.ownerName || 'Tuan Ali',
      activeHimaTargetId: activeHimaId,
      month: current,
      prevMonth: prev,
      targets: targetCards,
      alerts: alerts,
      history: monthTxs,
      health: health,
      leaks: leaks,
      weeklyPlan: weeklyPlan,
      investSim: investSim,
      simulations: {
        prevDeficitAmount: prevDeficitAmount,
        coveredByHarian: coveredByHarian,
        coveredByTakTerduga: coveredByTakTerduga,
        uncoveredPrevDeficit: uncoveredPrevDeficit,
        monthAnakSweepSim: current.buckets.anak.autoSweepSim,
        cumAnakSweepSim: cumAnakSweepSim,
        cumSedekahFlow: cumSedekahFlow,
        annualBufferBalance: Math.max(0, cumSupportHold - cumSupportAnnualSpent),
        cumSupportHold: cumSupportHold,
        cumSupportAnnualSpent: cumSupportAnnualSpent
      }
    };
  }

  function fmtNum(n) {
    return Math.round(Number(n) || 0).toLocaleString('id-ID');
  }

  w.TargetEngine = {
    classifyTx: classifyTx,
    daysInMonth: daysInMonth,
    shiftYM: shiftYM,
    remainingDaysInfo: remainingDaysInfo,
    normalizeRatios: normalizeRatios,
    analyze: analyze,
    fmtNum: fmtNum
  };
})(window);
