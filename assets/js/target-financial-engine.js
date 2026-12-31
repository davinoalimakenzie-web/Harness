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


  /* ---------------- Forecast 30/90 Hari + Tanggal Boncos (read-only) ----------------
     Saldo per hari dari: saldo tercatat Cashflow (in-out s.d. hari ini),
     payroll tgl 5 (data Workflow bulan sebelumnya, rumus sama; bulan
     berikutnya memakai bersih terakhir yang diketahui), pemasukan berulang
     non-gaji rata-rata 3 bulan lengkap terakhir (tgl 15), sekolah tgl 7,
     popok/susu mingguan, dan pengeluaran variabel rata-rata harian
     3 bulan terakhir (di luar pos Anak, diganti sekolah+popok tetap).
     Tidak mengubah data apa pun. */
  function parseDateUTC(ds) {
    var a = String(ds || '').split('-');
    return Date.UTC(parseInt(a[0], 10) || 2026, (parseInt(a[1], 10) || 1) - 1, parseInt(a[2], 10) || 1);
  }
  function fmtDateUTC(ms) {
    var d = new Date(ms);
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
  }
  function payrollNet(ym, data, todayStr) {
    if (!data || typeof data !== 'object' || !data.days) return null;
    var totalDays = daysInMonth(ym);
    var hadir = 0, terlambat = 0, libur = 0, menit = 0;
    for (var d = 1; d <= totalDays; d++) {
      var item = data.days[ym + '-' + String(d).padStart(2, '0')];
      if (!item || !item.status || item.status === 'none') continue;
      if (item.status === 'libur') { libur++; continue; }
      hadir++;
      var t = String(item.time || '09:00').split(':');
      var tMin = (parseInt(t[0], 10) || 9) * 60 + (parseInt(t[1], 10) || 0);
      if (tMin > 540) { terlambat++; menit += tMin - 540; }
    }
    if (!hadir && !libur) return null;
    var maps = Math.max(0, parseInt(data.bonusMapsCount, 10) || 0) * 1000;
    var unitCount = Math.max(0, parseInt(data.bonusUnitCount, 10) || 0);
    var unit = unitCount >= 350 ? unitCount * 2000 : unitCount * 1000;
    var curYM = String(todayStr || '').slice(0, 7);
    var maxHadir = ym < curYM ? hadir : Math.max(hadir, totalDays - libur);
    var rate = 0;
    if (hadir >= 27 && maxHadir >= 27) {
      rate = (libur === 0 && terlambat === 0) ? 15000 : (terlambat === 0 ? 10000 : (libur === 0 ? 10000 : 5000));
    }
    var gross = hadir * 135000 + maps + unit + rate * hadir;
    var bon = Math.max(0, parseInt(data.bonusBon, 10) || 0);
    var angsuran = Math.max(0, parseInt(data.bonusAngsuran, 10) || 0);
    var net = gross - terlambat * 15000 - Math.round(menit / 60 * 14000) - bon - angsuran;
    return { ym: ym, hadir: hadir, terlambat: terlambat, unitCount: unitCount, gross: gross, bon: bon, angsuran: angsuran, net: net };
  }

  function forecast(txs, opts) {
    opts = opts || {};
    var todayStr = opts.todayStr || (w.Store && w.Store.todayStr ? w.Store.todayStr() : new Date().toISOString().slice(0, 10));
    var horizon = Math.max(7, Math.min(180, parseInt(opts.horizonDays, 10) || 30));
    var cfg = opts.config || {};
    var sekolah = Math.max(0, Math.round(Number(cfg.forecastSekolah != null ? cfg.forecastSekolah : 600000)) || 0);
    var popok = Math.max(0, Math.round(Number(cfg.forecastPopokSusu != null ? cfg.forecastPopokSusu : 360000)) || 0);
    var floor = Math.max(0, Math.round(Number(cfg.forecastFloor != null ? cfg.forecastFloor : 1460000)) || 0);
    var payrollByMonth = opts.payrollByMonth || {};
    var varFactor = Number(opts.variabelFactor) > 0 ? Number(opts.variabelFactor) : 1;
    var recFactor = Number(opts.recurringFactor) >= 0 ? Number(opts.recurringFactor) : 1;
    var firstPayDelta = Math.round(Number(opts.firstPayDelta) || 0);
    var payDelta = Math.round(Number(opts.payDelta) || 0); var payCount = 0;

    var classified = [];
    (txs || []).forEach(function (tx) {
      var c = classifyTx(tx);
      if (c && c.date && c.date <= todayStr) classified.push(c);
    });
    var startBalance = 0;
    classified.forEach(function (c) { startBalance += c.kind === 'in' ? c.amount : -c.amount; });

    // Rata-rata 3 bulan lengkap terakhir sebelum bulan berjalan
    var curYM = todayStr.slice(0, 7);
    var months = [shiftYM(curYM, -3), shiftYM(curYM, -2), shiftYM(curYM, -1)];
    var monthDays = months.reduce(function (a, ym) { return a + daysInMonth(ym); }, 0);
    var nonGajiIn = 0, gajiIn = 0, variabelOut = 0, monthsWithData = 0;
    months.forEach(function (ym) {
      var has = false;
      classified.forEach(function (c) {
        if (c.ym !== ym) return;
        has = true;
        if (c.kind === 'in') {
          if (c.subKey === 'Gaji Intika') gajiIn += c.amount; else nonGajiIn += c.amount;
        } else if (c.bucket !== 'kebutuhan_anak') {
          variabelOut += c.amount;
        }
      });
      if (has) monthsWithData++;
    });
    var divisorMonths = Math.max(1, monthsWithData);
    var recurringIn = Math.round(nonGajiIn / divisorMonths * recFactor);
    var gajiAvg = Math.round(gajiIn / divisorMonths);
    var variabelPerDay = Math.round(variabelOut / Math.max(1, monthDays) * varFactor);

    // Payroll terakhir yang diketahui (untuk bulan-bulan sesudahnya)
    var lastPayroll = null;
    Object.keys(payrollByMonth).sort().forEach(function (ym) {
      var pn = payrollNet(ym, payrollByMonth[ym], todayStr);
      if (pn) lastPayroll = pn;
    });

    var eventsByDate = {};
    function addEvent(date, label, amount) {
      if (!amount) return;
      (eventsByDate[date] = eventsByDate[date] || []).push({ label: label, amount: amount });
    }
    var startMs = parseDateUTC(todayStr);
    var endMs = startMs + horizon * 86400000;
    var ymCursor = curYM;
    for (var i = 0; i < 8; i++) {
      var ym = shiftYM(ymCursor, i);
      // Gajian tgl 5: payroll bulan sebelumnya
      var prevYM = shiftYM(ym, -1);
      var pn = payrollNet(prevYM, payrollByMonth[prevYM], todayStr) || lastPayroll;
      var payAmt = pn ? pn.net : gajiAvg;
      var payLabel = pn ? ('Payroll ' + prevYM + (pn.bon ? ' (bon ' + fmtNum(pn.bon) + ')' : '')) : 'Gaji (rata-rata tercatat)';
      payCount++; addEvent(ym + '-05', payLabel, payAmt + payDelta + (payCount === 1 ? firstPayDelta : 0));
      addEvent(ym + '-07', 'Sekolah 2 anak', -sekolah);
      addEvent(ym + '-15', 'Pemasukan berulang non-gaji', recurringIn);
      [8, 15, 22, 28].forEach(function (day) {
        addEvent(ym + '-' + String(day).padStart(2, '0'), 'Popok/susu Theo', -Math.round(popok / 4));
      });
    }

    var series = [], events = [];
    var balance = startBalance, totalIn = 0, totalOut = 0;
    var floorBreach = balance < floor ? todayStr : null;
    var zeroBreach = balance < 0 ? todayStr : null;
    var minBalance = balance, minDate = todayStr;
    series.push({ date: todayStr, balance: balance, events: [] });
    for (var d2 = 1; d2 <= horizon; d2++) {
      var date = fmtDateUTC(startMs + d2 * 86400000);
      var dayEvents = eventsByDate[date] || [];
      var delta = -variabelPerDay;
      dayEvents.forEach(function (ev) {
        delta += ev.amount;
        if (ev.amount > 0) totalIn += ev.amount; else totalOut += -ev.amount;
        events.push({ date: date, label: ev.label, amount: ev.amount });
      });
      totalOut += variabelPerDay;
      balance += delta;
      if (!floorBreach && balance < floor) floorBreach = date;
      if (!zeroBreach && balance < 0) zeroBreach = date;
      if (balance < minBalance) { minBalance = balance; minDate = date; }
      series.push({ date: date, balance: balance, events: dayEvents });
    }
    return {
      todayStr: todayStr, horizonDays: horizon, floor: floor,
      startBalance: startBalance, endBalance: balance,
      minBalance: minBalance, minDate: minDate,
      floorBreachDate: floorBreach, zeroBreachDate: zeroBreach,
      totalIn: totalIn, totalOut: totalOut,
      recurringIn: recurringIn, gajiAvg: gajiAvg, variabelPerDay: variabelPerDay,
      sekolah: sekolah, popokSusu: popok,
      lastPayroll: lastPayroll, series: series, events: events,
      basisMonths: months, monthsWithData: monthsWithData
    };
  }


  /* Prediksi profesional: skenario, what-if bon, runway, Monte Carlo sederhana.
     Deterministik (seed tetap) agar hasil stabil & bisa diuji. Read-only. */
  function predict(txs, opts) {
    opts = opts || {};
    var base = forecast(txs, opts);
    function scen(name, vf, rf) {
      var f = forecast(txs, Object.assign({}, opts, { variabelFactor: vf, recurringFactor: rf }));
      return { name: name, endBalance: f.endBalance, minBalance: f.minBalance, floorBreachDate: f.floorBreachDate, zeroBreachDate: f.zeroBreachDate };
    }
    var scenarios = [scen('Pesimis', 1.2, 0.8), scen('Basis', 1, 1), scen('Optimis', 0.85, 1.15)];
    var bon = base.lastPayroll ? (base.lastPayroll.bon || 0) : 0;
    var angsuran = 500000;
    var approved = forecast(txs, Object.assign({}, opts, { firstPayDelta: bon > angsuran ? bon - angsuran : 0, payDelta: -angsuran }));
    var rejected = forecast(txs, opts);
    function runway(f) {
      if (f.zeroBreachDate) return Math.max(0, Math.round((parseDateUTC(f.zeroBreachDate) - parseDateUTC(f.todayStr)) / 86400000));
      return null;
    }
    // Monte Carlo: jitter harian variabel (normal approx) + guncangan bulanan
    var seed = 20270101;
    function rnd() { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }
    function gauss() { return (rnd() + rnd() + rnd() + rnd() - 2) / 2; }
    var paths = 1000, ends = [], survive = 0, aboveFloor = 0;
    var deltas = [];
    for (var i = 1; i < base.series.length; i++) deltas.push(base.series[i].balance - base.series[i - 1].balance);
    for (var p = 0; p < paths; p++) {
      var bal = base.startBalance, ok = bal >= 0;
      var shock = gauss() * 0.15;
      for (var d = 0; d < deltas.length; d++) {
        var jitter = gauss() * Math.max(10000, base.variabelPerDay * 0.6);
        bal += deltas[d] * (1 + shock * 0.3) - jitter;
        if (bal < 0) ok = false;
      }
      ends.push(bal); if (ok) survive++; if (bal >= base.floor) aboveFloor++;
    }
    ends.sort(function (a, b) { return a - b; });
    function pct(q) { return Math.round(ends[Math.min(paths - 1, Math.floor(q * paths))]); }
    return {
      base: base, scenarios: scenarios,
      whatIf: {
        bon: bon, angsuran: angsuran,
        approved: { endBalance: approved.endBalance, minBalance: approved.minBalance, zeroBreachDate: approved.zeroBreachDate },
        rejected: { endBalance: rejected.endBalance, minBalance: rejected.minBalance, zeroBreachDate: rejected.zeroBreachDate }
      },
      runwayDays: runway(base),
      monteCarlo: { paths: paths, survivePct: Math.round(survive / paths * 100), aboveFloorPct: Math.round(aboveFloor / paths * 100), p10: pct(0.1), p50: pct(0.5), p90: pct(0.9) }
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
    forecast: forecast,
    predict: predict,
    payrollNet: payrollNet,
    fmtNum: fmtNum
  };
})(window);
