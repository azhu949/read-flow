/**
 * 朗读背景音乐。
 *
 * 只支持从本机导入音频文件，不内置曲目。
 * 导入的文件复制到应用文档目录的 bgm/ 下长期保留，
 * 朗读时循环播放所选曲目，音量单独控制。
 */

/** 可保存的背景音乐数量上限 */
export const READER_BGM_TRACK_LIMIT = 10;

/** 单个背景音乐文件大小上限 */
export const READER_BGM_MAX_BYTES = 30 * 1024 * 1024;

/** 背景音乐音量范围（0~1），默认压低以突出人声 */
export const READER_BGM_VOLUME_RANGE = { min: 0, max: 1, step: 0.05 } as const;

export const READER_BGM_DEFAULT_VOLUME = 0.35;

/** 一条用户导入的背景音乐 */
export interface ReaderBgmTrack {
  /** 应用内唯一标识，同时作为选中值 */
  id: string;
  /** 展示名称，默认取文件名 */
  name: string;
  /** 应用内音频文件地址 */
  uri: string;
}
