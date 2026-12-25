import {
  buildCharacterFeatureCode12,
  DEFAULT_ANTI_CLICHE_BANNED_PHRASES,
  initActorScarcities,
  sealIcebergKernel,
  setAppellation as coreSetAppellation,
  type CharacterIdentityAnchor,
  type Draft,
  type EntityState,
  type VoiceTextureProfile,
} from 'lca-entelecheia'

export interface BuiltinResidentSeed {
  id: string
  givenName: string
  standingHeightCm: number
  reachCm: number
  buildAnchor: (worldSeed: string | number) => CharacterIdentityAnchor
  /** Returns the matching expanded outdoor/venue place where this resident naturally frequents, or null if town hasn't expanded there yet. */
  selectEntryPlace: (places: readonly EntityState[]) => EntityState | null
  /** Scene-grounded R0 first-sight appellation before Taozi learns their name. */
  firstSightLabelForPlace: (place: EntityState) => string
  initialWhoFacet: (place: EntityState) => string
  initialActivitySummary: (place: EntityState) => string
}

const QINGXI_VOICE_TEXTURE: VoiceTextureProfile = {
  sentenceLengthBias: 'medium_conversational',
  lexicalRegister: '清淡细致的日常口语，习惯用具体光影、水面与纸页触感代替空泛抒情词（如“花多得连桥影都遮住了”）',
  openingHabit: '先停下手里的铅笔或书页看清眼前的细节再轻声开口，不抢话，也不复述对方的问句',
  deflectionHabit: '遇到没把握或涉及自己未画完的草稿时，轻轻合上速写本夹好硫酸纸书签，把话头转回眼前的植物或风向',
  familiarityShift: {
    strangerR0R1: '礼貌克制、说话轻缓，只就借阅的图鉴、避雨屋檐或河岸花期聊两句实在见闻',
    familiarR2R3: '会自然翻开线圈本指给你看夹着的干花瓣或半页桥影草图，记得你上次提过的季节细节',
  },
  offDutyQuirks: [
    '习惯在速写本里夹半透明硫酸纸防铅粉蹭脏对页',
    '下雨天喜欢坐旧书店靠窗木桌核对植物图鉴',
    '看水面时总爱留意桥墩两侧水流分开的纹路',
  ],
  specialistWakeTriggers: ['辨认河岸换季植物物候', '修补受潮画纸与旧画册折角', '记录上游回水弯落花漂流轨迹'],
}

export function buildQingxiLivingAnchor(worldSeed: string | number): CharacterIdentityAnchor {
  const base: Omit<CharacterIdentityAnchor, 'featureCode12'> = {
    livelihoodId: 'botanical_sketch_upperclassman',
    livelihoodLabel: '带线圈速写本的学姐',
    appearanceReason: '课余常在街角旧书店查阅植物画册，或沿着河湾上游林荫道记录换季水岸物候',
    ageCohort: 'college_18_23',
    ageYears: 21,
    genderPresentation: 'female',
    personaFingerprint: {
      socialTemperature: 'absorbed_delayed',
      actionTempo: 'steady_unhurried',
      speechCadence: '轻声细看光影细节，句子干净留白、不端文艺腔也不说教',
      bannedPhrases: [...DEFAULT_ANTI_CLICHE_BANNED_PHRASES],
    },
    visual: {
      facialBoneAndFeatures: {
        jawContour: 'short_round_face',
        jawDescription: '秀气柔和的短圆脸与纤巧下巴，低眼位温和稚气',
        browEyeSlope: 'upturned_narrow_eyes',
        browEyeDescription: '清澈专注的眉眼，低头看画册时眼睫微垂',
        skinAndLocalMark: '右耳侧常别一枚细巧发夹拢住碎发',
        hairStyleCategory: 'soft_loose_long',
        hairFunctionalReason: '柔顺微卷长发自然垂落，写生低头时用右侧发夹固定防遮挡视线',
      },
      somaticAndPose: {
        standingHeightCm: 155,
        heightBucket: 'petite_150_158',
        buildArchetype: 'compact_sturdy',
        buildDescription: '155cm 娇小纤细身形、窄肩比例匀称',
        staticWeightBias: '站立翻看本子时重心安稳落在承重腿，微倾半步避开过道',
        handHabit: '左手托稳线圈 B5 速写本背板，右手执铅笔或轻捏硫酸纸书签角',
        recommendedPoseArchetype: 'B2',
      },
      layeredAttireAndValueBlock: {
        silhouetteGeometry: 'cropped_vest_wide_trousers',
        outerLayer: '清爽米白短款领口系带日常上装（冬季换暖色短呢外套）',
        midOrBaseLayer: '干净合身浅色衬衣内搭',
        footwearAndLower: '深色中低腰百褶半裙配轻便日常步鞋',
        weatheredMarks: ['速写本金属线圈微磨亮', '袖口粘着极淡铅笔灰'],
        luminancePattern: 'split_light_top_charcoal_bottom',
        luminanceDescription: '上浅米白高明度与下深色裙装形成清晰明度分界，不依赖红绿色相区分',
        groundedCostumeNote: null,
      },
      antiClicheForbid: ['禁止拉长短款上衣下摆遮盖腰线', '禁止把娇小 155cm 拔高成模特长腿比例'],
      modernSliceOfLifeTag: 'modern_coastal_university_town',
    },
  }

  const sealedIceberg = sealIcebergKernel(`qingxi-builtin:${String(worldSeed)}`, {
    kernelId: 'ice_qingxi_coil_sketchbook',
    quadrant: 'hidden_known',
    pastDailyKnot: '去年春天在河湾上游见过一次遮住桥影的花筏，当时没带够画纸只匆忙夹了一枚湿花瓣；这学期一直想在旧画册归还前把整段河岸四季的水位与花期补画完整，又怕自己画得太慢赶不上换季',
    somaticProjection: '有人催促赶时间或随口断言某处风景“去年肯定怎样”时，会下意识用指尖护住线圈本里的硫酸纸隔页，只轻声讲自己真正亲眼看到的那一小段',
    triggerKeywords: ['花筏', '桥影', '硫酸纸', '线圈本', '归还画册'],
    derivedAnomalyMark: '随身线圈 B5 速写本中段有一页边缘微皱、夹着半透明硫酸纸保护页',
    cherishedPropSpec: {
      kind: 'coil_b5_botanical_sketchbook',
      label: '夹着硫酸纸书签的线圈 B5 速写本',
      caps: ['portable', 'rigid'],
      v: { mass: 1, area: 1 },
      wearDetail: '双线圈装订完好连续，中段夹着半透明硫酸纸与一枚压干的旧春花瓣',
      originAnchor: '大一写生课攒下的第一本双线圈 B5 速写本，内页夹着去年河湾拾到的干樱花瓣与硫酸纸书签',
    },
    secondaryTownSlot: 'old_bookstore_window_reader',
  })

  return {
    ...base,
    featureCode12: buildCharacterFeatureCode12(base),
    personalName: {
      surname: '',
      givenName: '晴汐',
      fullName: '晴汐',
      familiarNick: '晴汐学姐',
    },
    voiceTexture: QINGXI_VOICE_TEXTURE,
    sealedIceberg,
  }
}

export const QINGXI_RESIDENT_SEED: BuiltinResidentSeed = {
  id: 'qingxi',
  givenName: '晴汐',
  standingHeightCm: 155,
  reachCm: 189,
  buildAnchor: buildQingxiLivingAnchor,
  selectEntryPlace(places) {
    // Only enters naturally AFTER town exploration expands beyond the initial 3 minimal places (room/coast/swing)
    const expandedPlaces = places.filter(
      (p) =>
        p.lifecycle === 'active'
        && p.id !== 'room'
        && p.id !== 'coast'
        && p.id !== 'swing',
    )
    if (expandedPlaces.length === 0) return null
    const bookstoreOrLane = expandedPlaces.find(
      (p) =>
        /book|shop|library|old_street|lane/.test(p.kind)
        || /书店|旧街|画材|图书/.test(p.label),
    )
    if (bookstoreOrLane) return bookstoreOrLane
    const upstreamRiver = expandedPlaces.find(
      (p) =>
        /river_trail|trail|bend|bridge/.test(p.kind)
        || /河湾|上游|林荫|木桥/.test(p.label),
    )
    return upstreamRiver ?? null
  },
  firstSightLabelForPlace(place) {
    if (/书店|旧街|图书|book|shop|old_street/.test(`${place.kind}:${place.label}`)) {
      return '旧书店靠窗翻图鉴的女生'
    }
    return '河湾边拿线圈本写生的女生'
  },
  initialWhoFacet(place) {
    return `在${place.label}一带安静翻看图鉴与写生的学姐，手里常托着一本双线圈 B5 速写本。`
  },
  initialActivitySummary(place) {
    if (/书店|旧街|图书|book|shop|old_street/.test(`${place.kind}:${place.label}`)) {
      return `在${place.label}靠窗位置对照旧图鉴，往线圈速写本里记着几笔`
    }
    return `站在${place.label}边看水光与树影，低头在线圈速写本上添了几笔`
  },
}

export const BUILTIN_RESIDENT_SEEDS: readonly BuiltinResidentSeed[] = [
  QINGXI_RESIDENT_SEED,
]

/**
 * Materializes any eligible built-in resident seed into `Draft` once its natural town habitat
 * has been discovered through organic exploration. Zero Day-1 protagonist bias!
 */
export function materializeEligibleBuiltinResidentSeeds(params: {
  draft: Draft
  worldSeed: string | number
  places: readonly EntityState[]
}): Array<{ seed: BuiltinResidentSeed; place: EntityState; firstSightLabel: string }> {
  const { draft, worldSeed, places } = params
  const spawned: Array<{ seed: BuiltinResidentSeed; place: EntityState; firstSightLabel: string }> = []

  for (const seed of BUILTIN_RESIDENT_SEEDS) {
    if (draft.entity(seed.id)) continue
    const targetPlace = seed.selectEntryPlace(places)
    if (!targetPlace) continue

    const anchor = seed.buildAnchor(worldSeed)
    const init = initActorScarcities(worldSeed, seed.id, anchor)
    const firstSightLabel = seed.firstSightLabelForPlace(targetPlace)

    draft.spawnEntity({
      id: seed.id,
      label: seed.givenName,
      kind: 'resident',
      caps: ['person', 'routine'],
      precision: 'P2',
      tags: ['builtin_resident_seed'],
      v: {
        stateRevision: 1,
        mood: '专注',
        activitySummary: seed.initialActivitySummary(targetPlace),
        time_slack: init.scarcities.timeSlack,
        money: init.scarcities.money,
        stamina: init.scarcities.stamina,
        mental_energy: init.scarcities.mentalEnergy,
        currentActivity: init.currentActivity,
      },
      limits: {
        time_slack: 100,
        money: 500,
        stamina: 100,
        mental_energy: 100,
      },
      profile: {
        standingHeightCm: seed.standingHeightCm,
        heightBasis: 'character-profile',
        dominantHand: 'right',
        reachCm: seed.reachCm,
        referencePlane: 'floor_0',
      },
      attention: {
        interests: ['flora', 'water_surface', 'old_books', 'light_shadow'],
        bandwidth: 3,
      },
      identityAnchor: anchor,
    })
    draft.link('at', seed.id, targetPlace.id)

    // Spawn her cherished coil B5 sketchbook carried by Qingxi so M5 speech anchors on its immutable provenance
    const propSpec = anchor.sealedIceberg?.cherishedPropSpec
    if (propSpec) {
      const propId = `prop_${seed.id}_sketchbook`
      if (!draft.entity(propId)) {
        draft.spawnEntity({
          id: propId,
          label: propSpec.label,
          kind: propSpec.kind,
          caps: [...propSpec.caps],
          precision: 'P2',
          v: {
            ...propSpec.v,
            wearDetail: propSpec.wearDetail,
            ...(propSpec.originAnchor ? { originAnchor: propSpec.originAnchor } : {}),
          },
        })
        draft.link('carry', seed.id, propId)
      }
    }

    // Seed R0 first-sight appellation so Taozi refers to her by scene impression until R1/R2 bond forms!
    coreSetAppellation(draft, 'taozi', seed.id, {
      appellation: firstSightLabel,
      basis: `r0_first_sight:builtin_seed:${targetPlace.id}`,
      recognized: false,
      sinceAt: draft.at,
    })

    spawned.push({ seed, place: targetPlace, firstSightLabel })
  }

  return spawned
}
