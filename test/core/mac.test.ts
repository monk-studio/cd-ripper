import { expect, test } from "vitest"
import { autoOpenIn, deviceIn, driveIn, type Machine, modelIn, openMacDrive } from "../../core/mac"
import { SECTOR_BYTES } from "../../core/toc"

const STATUS = " Vendor   Product           Rev \n HL-DT-ST BD-RE BP71N       1.03\n\n           Type: CD-ROM               Name: /dev/disk4\n"
test("reads the drive, its model and its disc from drutil", () => {
  const header = "   Vendor   Product           Rev   Bus       SupportLevel\n"
  expect(driveIn(`${header}1  HL-DT-ST BD-RE BP71N       1.03  USB       Unsupported\n`)).toBe("HL-DT-ST BD-RE BP71N")
  expect([driveIn(header), driveIn("")]).toEqual([null, null])
  expect([modelIn(STATUS), modelIn("")]).toEqual(["HL-DT-ST BD-RE BP71N", null])
  expect([deviceIn(STATUS), deviceIn(STATUS.replace(/Name.*/, ""))]).toEqual(["/dev/disk4", null])
})

test("reads which app opens for a music CD", () => {
  expect(["{\n    action = 101;\n}\n", "", "{\n    action = 1;\n}\n", "{\n    action = 5;\n}\n", '{\n    action = 5;\n    otherapp = {\n        "_CFURLString" = "file:///Applications/CDR.app/";\n    };\n}\n'].map(autoOpenIn)).toEqual(["music", "music", null, "other", "cdr"])
})

/** An LG BP71N: takes 4x but nothing slower, and has C2 errors in one sector */
const machine = (over: Partial<Machine> = {}) => {
  const asked: string[] = []
  let speed = 24 * 0xb0
  const all: Machine = {
    run: () => STATUS, openDrive: (device) => { asked.push(device) }, closeDrive() {}, readToc: () => new ArrayBuffer(0),
    readSectors(lba, _area, size, into) { asked.push(`${size}`); for (let k = 0; k < into.length / size; k++) { into.fill(lba + k, k * size, k * size + SECTOR_BYTES); if (size > SECTOR_BYTES && lba + k === 11) into[k * size + 2400] = 1 } },
    speed: () => speed, setSpeed: (want) => { if (want >= 4 * 0xb0) speed = Math.min(want, 24 * 0xb0) }, ...over,
  }
  return { asked, speed: () => speed, drive: openMacDrive(all, "/dev/disk4") }
}

test("C2 flags come with the audio, and a drive without them is asked only once", () => {
  const { drive, asked } = machine(), into = new Uint8Array(3 * SECTOR_BYTES)
  expect(drive.readC2(10, into)).toEqual([false, true, false])
  expect([into[0], into[SECTOR_BYTES], into.at(-1), asked[0]]).toEqual([10, 11, 12, "/dev/rdisk4"])
  const plain: number[] = [], none = machine({ readSectors(_lba, _area, size, to) { plain.push(size); if (size > SECTOR_BYTES) throw new Error("unsupported"); to.fill(1) } }).drive
  expect([none.readC2(0, into), none.readC2(0, into)]).toEqual([null, null])
  expect(plain).toEqual([2646, 2352, 2352])
  // A sector that can't be read either way is an error, and says nothing about C2
  expect(() => machine({ readSectors() { throw new Error("medium error") } }).drive.readC2(0, into)).toThrow("medium error")
})

test("slowing down steps up to the slowest speed the drive takes", () => {
  const { drive, speed } = machine()
  expect([drive.setSpeed(1), speed()]).toEqual([true, 4 * 0xb0])
  expect([drive.setSpeed(null), speed()]).toEqual([true, 24 * 0xb0])
  expect(machine({ setSpeed() {} }).drive.setSpeed(1)).toBe(false)
  expect(machine({ speed() { throw new Error("unsupported") } }).drive.setSpeed(1)).toBe(false)
})
